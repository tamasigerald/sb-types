import { DatasourceListResponse, DatasourceResponse } from "@/types";
import { CliError } from "./errors";
import { request } from "./request";

type Options = {
  datasource: string;
  cv: string;
};

/** The most entries Storyblok returns per page. */
const PER_PAGE = 1000;

const isDatasourceResponse = (body: unknown): body is DatasourceResponse =>
  typeof body === "object" &&
  body !== null &&
  Array.isArray((body as DatasourceResponse).datasource_entries) &&
  (body as DatasourceResponse).datasource_entries.every(
    (entry) =>
      typeof entry === "object" && entry !== null && typeof entry.name === "string"
  );

const HTTP_HINTS: Record<number, string> = {
  401: "check your API token",
  404: "check the datasource name and the API endpoint",
};

/** The network reason of a failed `fetch`, such as `ECONNREFUSED`. */
const networkReason = (error: unknown) => {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
  return cause?.code || cause?.message || (error as Error)?.message || "unknown error";
};

/** The `total` header: how many entries there are across all pages. */
const parseTotal = (header: string | null) => {
  const total = /^\d+$/.test(header ?? "") ? Number(header) : NaN;
  return Number.isSafeInteger(total) ? total : null;
};

/**
 * Fetches one page of a list endpoint: checks the status, reads the JSON, checks its shape and
 * reads the `total` header. Every failure is thrown as a `CliError` made by `fail`.
 */
const fetchPage = async <T>(
  endpoint: string,
  token: string,
  path: string,
  query: Record<string, string>,
  isValid: (body: unknown) => body is T,
  shape: string,
  fail: (reason: string) => CliError
) => {
  const params = new URLSearchParams({ token, ...query });

  const { response, text, retries } = await request(
    `${endpoint}/${path}?${params.toString()}`
  ).catch((error) => {
    throw fail(`request failed (${networkReason(error)})`);
  });

  if (!response.ok) {
    const hint =
      response.status === 429
        ? `still rate limited after ${retries} retries`
        : HTTP_HINTS[response.status];
    throw fail(
      `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}${
        hint ? `, ${hint}` : ""
      }`
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw fail("the response is not valid JSON");
  }

  if (!isValid(body)) {
    throw fail(`unexpected response shape, expected ${shape}`);
  }

  const total = parseTotal(response.headers.get("total"));
  if (total === null) {
    throw fail("the response has a missing or invalid `total` header");
  }

  return { body, total };
};

const isDatasourceListResponse = (body: unknown): body is DatasourceListResponse =>
  typeof body === "object" &&
  body !== null &&
  Array.isArray((body as DatasourceListResponse).datasources) &&
  (body as DatasourceListResponse).datasources.every(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      typeof item.name === "string" &&
      typeof item.slug === "string"
  );

/**
 * Looks the datasource up in the space's list of datasources, page by page. A datasource with no
 * entries is only valid when it exists: an unknown name must never become `never`.
 */
const assertDatasourceExists = async (
  endpoint: string,
  token: string,
  datasource: string,
  fail: (reason: string) => CliError
) => {
  const lookupFailed = (reason: string) =>
    fail(`no entries, and the datasource list could not be checked: ${reason}`);

  let seen = 0;
  for (let page = 1; ; page++) {
    const { body, total } = await fetchPage(
      endpoint,
      token,
      "datasources",
      { per_page: String(PER_PAGE), page: String(page) },
      isDatasourceListResponse,
      "a `datasources` list of items with a `name` and a `slug`",
      (reason) => lookupFailed(reason)
    );

    // Storyblok takes the slug as the `datasource` of the entries; the name is accepted too.
    if (body.datasources.some((item) => item.slug === datasource || item.name === datasource)) {
      return;
    }

    seen += body.datasources.length;
    if (seen >= total) {
      throw fail(
        "the datasource does not exist in this space, check the datasource name and the API endpoint"
      );
    }
    // The page size may be lower than asked for. An empty page before the total is reached is not valid.
    if (!body.datasources.length) {
      throw lookupFailed(`got ${seen} of ${total} datasources, then an empty page`);
    }
  }
};

/** Fetches every page of a datasource, all with the same `cv`. */
export const fetchStoryblokDatasource = async (
  endpoint: string,
  token: string,
  options: Options
): Promise<DatasourceResponse> => {
  const fail = (reason: string) =>
    new CliError(`Datasource "${options.datasource}": ${reason}`);

  const entries: DatasourceResponse["datasource_entries"] = [];
  let total: number | undefined;

  for (let page = 1; total === undefined || entries.length < total; page++) {
    const result = await fetchPage(
      endpoint,
      token,
      "datasource_entries",
      {
        datasource: options.datasource,
        per_page: String(PER_PAGE),
        page: String(page),
        cv: options.cv,
      },
      isDatasourceResponse,
      "a `datasource_entries` list of entries with a `name`",
      fail
    ).then(({ body, total }) => ({ entries: body.datasource_entries, total }));
    total ??= result.total;
    entries.push(...result.entries);

    // Incomplete types must never be written, so anything that does not add up stops the run.
    if (result.total !== total) {
      throw fail(`the number of entries changed from ${total} to ${result.total} while fetching`);
    }
    const expected = Math.min(page * PER_PAGE, total);
    if (entries.length !== expected) {
      throw fail(`expected ${expected} of ${total} entries after page ${page}, but got ${entries.length}`);
    }
  }

  if (!entries.length) {
    await assertDatasourceExists(endpoint, token, options.datasource, fail);
  }

  return { datasource_entries: entries };
};
