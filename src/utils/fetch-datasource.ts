import { DatasourceResponse } from "@/types";
import { CliError } from "./errors";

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
  per_page?: number;
  page?: number;
  cv: string;
};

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

export const fetchStoryblokDatasource = async (
  endpoint: string,
  token: string,
  options: Options
): Promise<DatasourceResponse> => {
  const fail = (reason: string) =>
    new CliError(`Datasource "${options.datasource}": ${reason}`);

  const params = new URLSearchParams();
  params.append("token", token);
  params.append("datasource", options.datasource);

  params.append("per_page", options?.per_page?.toString() || "250");

  params.append("cv", options.cv || new Date().toISOString());

  if (options.page) {
    params.append("page", options.page.toString());
  }

  let response: Response;
  let text = "";
  try {
    response = await fetch(`${endpoint}/datasource_entries?${params.toString()}`);
    // Reading the body can fail too, such as a connection that drops after the headers.
    if (response.ok) text = await response.text();
  } catch (error) {
    throw fail(`request failed (${networkReason(error)})`);
  }

  if (!response.ok) {
    const hint = HTTP_HINTS[response.status];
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

  return body;
};
