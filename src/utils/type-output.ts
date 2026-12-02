import { inspect } from "node:util";

import { CliError } from "./errors";
import type { ConfigDatasource, DatasourceResponse, DatasourceUse } from "@/types";

const ESCAPES: Record<string, string> = {
  "\\": "\\\\",
  "'": "\\'",
  "\b": "\\b",
  "\t": "\\t",
  "\n": "\\n",
  "\f": "\\f",
  "\r": "\\r",
};

// Quotes, backslashes, control characters (C0, DEL and C1), line and paragraph separators, and lone surrogates.
const NEEDS_ESCAPE =
  /[\\'\u0000-\u001f\u007f-\u009f\u2028\u2029]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** A single-quoted TypeScript string literal that holds exactly `text`. No formatter is needed. */
export const toStringLiteral = (text: string) =>
  `'${text.replace(
    NEEDS_ESCAPE,
    (char) => ESCAPES[char] ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
  )}'`;

/** Words that cannot be the name of a type alias: reserved words and built-in type names. */
const RESERVED_TYPE_NAMES = new Set(
  (
    "any as bigint boolean break case catch class const continue debugger default delete do else " +
    "enum export extends false finally for function if implements import in infer instanceof interface keyof let " +
    "never new null number object package private protected public readonly return static string super switch " +
    "symbol this throw true try typeof undefined unique unknown var void while with yield await"
  ).split(" ")
);

const TYPE_NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u;

const HINT = "Set `typeName` on the datasource to choose the name.";

/** The type name of a datasource: `typeName`, or the name in PascalCase (`global-translations` becomes `GlobalTranslations`). */
export const getTypeName = ({ name, typeName }: ConfigDatasource) => {
  if (typeName !== undefined && typeof typeName !== "string") {
    throw new CliError(`Datasource "${name}": \`typeName\` must be a string.`);
  }

  const result =
    typeName ??
    name
      .split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join("");

  if (!TYPE_NAME.test(result)) {
    throw new CliError(
      `Datasource "${name}": "${result}" is not a valid TypeScript type name. ${HINT}`
    );
  }
  if (RESERVED_TYPE_NAMES.has(result)) {
    throw new CliError(
      `Datasource "${name}": "${result}" is a reserved word and cannot be a type name. ${HINT}`
    );
  }
  return result;
};

/** Fails when two datasources of one output file get the same type name. */
export const assertUniqueTypeNames = (
  datasources: { name: string; typeName: string }[],
  displayPath: string
) => {
  const seen = new Map<string, string>();
  for (const { name, typeName } of datasources) {
    const first = seen.get(typeName);
    if (first !== undefined) {
      throw new CliError(
        `Datasources "${first}" and "${name}" both generate the type "${typeName}" in ${displayPath}. ${HINT}`
      );
    }
    seen.set(typeName, name);
  }
};

/** What a datasource type holds: entry names (the default) or entry values. */
export const getUse = ({ name, use }: ConfigDatasource): DatasourceUse => {
  if (use === undefined) return "name";
  if (use !== "name" && use !== "value") {
    throw new CliError(
      `Datasource "${name}": \`use\` must be "name" or "value", got ${inspect(use, { depth: 0, breakLength: Infinity })}.`
    );
  }
  return use;
};

/** The type of one datasource: the entry names or values without duplicates, sorted, or `never` when there are none. */
export const parseDatasourceResponse = (
  response: DatasourceResponse,
  { name, typeName, use }: { name: string; typeName: string; use: DatasourceUse }
) => {
  const texts = response.datasource_entries.map((entry) => {
    if (typeof entry[use] !== "string") {
      throw new CliError(`Datasource "${name}": an entry has no \`${use}\` text, so it cannot go into the type.`);
    }
    return entry[use];
  });
  const names = [...new Set(texts)].sort();
  return `\nexport type ${typeName} = ${
    names.length ? names.map(toStringLiteral).join(" | ") : "never"
  };`;
};
