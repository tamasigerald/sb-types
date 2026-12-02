export type DatasourceResponse = {
  datasource_entries: {
    id: number;
    name: string;
    value: string;
    dimension_value: null | string;
  }[];
};

export type DatasourceListResponse = {
  datasources: { id: number; name: string; slug: string }[];
};

/** What a datasource type holds: the entry names or the entry values. */
export type DatasourceUse = "name" | "value";

export type ConfigDatasource = {
  /** Storyblok datasource name (the slug, such as `global-translations`) */
  name: string;
  /**
   * Name of the generated type. Use it when the name converted from the datasource name is
   * not a valid TypeScript type name, or when two datasources in one file get the same name.
   * @default the datasource name in PascalCase (`global-translations` becomes `GlobalTranslations`)
   */
  typeName?: string;
  /**
   * Whether the type holds the entry names or the entry values (the base `value`, not `dimension_value`).
   * @default "name"
   */
  use?: DatasourceUse;
  /**
   * Output file name, relative to the folder of `outputPath`
   * (`outputPath: "./types/sb-types.ts"` and `outputFile: "colors.ts"` write `./types/colors.ts`).
   * Datasources with the same resolved path share one file.
   * @default the file name of `outputPath`
   */
  outputFile?: string;
  /**
   * Accepted for compatibility only: every entry is always fetched.
   * @deprecated Ignored
   */
  amount?: number;
};

export type ConfigOptions = {
  /**
   * Storyblok API options
   * @example {
   *  endpoint: process.env.STORYBLOK_ENDPOINT,
   *  token: process.env.STORYBLOK_TOKEN
   * }
   */
  api: {
    endpoint: string;
    token: string;
  };
  /**
   * List of datasources to fetch
   * @example [
   * {
   * name: "global-translations",
   * outputFile: "global-translations.ts",
   * },
   */
  datasources: ConfigDatasource[];
  /**
   * Path to the output file. If not specified, the default path will be used.
   * Datasources with an `outputFile` are written to that file in the same folder.
   * @default "./types/sb-types.ts"
   */
  outputPath?: string;
  /**
   * Cache validation string
   * @default new Date().toISOString()
   */
  cache_validation?: string;
};

export type ProgramOptions = {
  /** Accepted for compatibility only: output files are always overwritten */
  overwrite: boolean;
  /** Path to env file to load environment variables from
   * @default "./.env"
   * */
  envPath: string;
  /** Write nothing; fail when an output file is missing or outdated */
  check?: boolean;
  /** Shortcut for `--format prettier`
   * @default false
   */
  prettier: boolean;
  /** Formatter for the generated files: `prettier` or `biome`. Without it nothing is formatted. */
  format?: string;
};
