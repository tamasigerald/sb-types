import { DatasourceResponse } from "@/types";
import { CliError } from "./errors";
import { request } from "./request";

export const parseDatasourceResponse = (
  response: DatasourceResponse,
  key: string
) => {
  return `\nexport type ${
    // string is like "global-translations" => "GlobalTranslations"
    key
      .split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join("")
  } = '${response.datasource_entries
    .map(({ name }: { name: string }) => name)
    .sort()
    .join("' | '")}';`;
};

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

const fetchPage = async (
  endpoint: string,
  token: string,
  { datasource, cv }: Options,
  page: number,
  fail: (reason: string) => CliError
) => {
  const params = new URLSearchParams({
    token,
    datasource,
    per_page: String(PER_PAGE),
    page: String(page),
    cv,
  });

  const { response, text, retries } = await request(
    `${endpoint}/datasource_entries?${params.toString()}`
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

  if (!isDatasourceResponse(body)) {
    throw fail("unexpected response shape, expected a `datasource_entries` list of entries with a `name`");
  }

  const total = parseTotal(response.headers.get("total"));
  if (total === null) {
    throw fail("the response has a missing or invalid `total` header");
  }

  return { entries: body.datasource_entries, total };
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
    const result = await fetchPage(endpoint, token, options, page, fail);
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

  return { datasource_entries: entries };
};
