import fs from "node:fs";
import path from "node:path";

import { DEFAULT_OUTPUT_PATH } from "@/constants";
import {
  CliError,
  checkConfigFile,
  formatError,
  fetchStoryblokDatasource,
  getName,
  getProgramOptions,
  parseDatasourceResponse,
  prettierFormat,
  registerSecret,
} from "@/utils";

type OutputFile = {
  /** Path as shown to the user */
  displayPath: string;
  /** Absolute path */
  filePath: string;
  datasources: { name: string; data: string }[];
};

/** The file a path finally points to, following links, even a link whose target does not exist yet. */
const realTarget = (filePath: string) => {
  try {
    return fs.realpathSync(filePath);
  } catch {
    try {
      // A dangling link: stay on the link's target instead of replacing the link.
      return path.resolve(path.dirname(filePath), fs.readlinkSync(filePath));
    } catch {
      return filePath;
    }
  }
};

const statFile = (filePath: string) => {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
};

/**
 * Writes every file, or none of them: each is staged beside its target, then renamed.
 * If a rename fails, files already replaced are restored from memory.
 */
const writeFiles = (files: { displayPath: string; filePath: string; content: string }[]) => {
  const staged: { temp: string; filePath: string }[] = [];
  const replaced: { filePath: string; previous: Buffer | null }[] = [];

  try {
    for (const { displayPath, content, ...file } of files) {
      fs.mkdirSync(path.dirname(file.filePath), { recursive: true });
      // Write through a link, so the file it points to changes and the link stays.
      const filePath = realTarget(file.filePath);
      const existing = statFile(filePath);
      if (existing) {
        try {
          fs.accessSync(filePath, fs.constants.W_OK);
        } catch {
          throw new CliError(`Could not write ${displayPath}: the file is not writable`);
        }
      }
      const temp = `${filePath}.${process.pid}.tmp`;
      staged.push({ temp, filePath });
      try {
        fs.writeFileSync(temp, content);
        if (existing) fs.chmodSync(temp, existing.mode & 0o7777);
      } catch (error) {
        throw new CliError(`Could not write ${displayPath}: ${(error as Error).message}`);
      }
    }

    for (const { temp, filePath } of staged) {
      const previous = fs.existsSync(filePath) && fs.statSync(filePath).isFile() ? fs.readFileSync(filePath) : null;
      fs.renameSync(temp, filePath);
      replaced.push({ filePath, previous });
    }
  } catch (error) {
    // Cleanup is best effort: it must never hide the error that started it.
    for (const { filePath, previous } of replaced.reverse()) {
      try {
        if (previous) fs.writeFileSync(filePath, previous);
        else fs.rmSync(filePath, { force: true });
      } catch {}
    }
    for (const { temp } of staged) {
      try {
        fs.rmSync(temp, { force: true });
      } catch {}
    }
    if (error instanceof CliError) throw error;
    throw new CliError(`Could not write the output files: ${(error as Error).message}`);
  }
};

export const init = async () => {
  const options = getProgramOptions();
  const config = await checkConfigFile();

  if (!config.api || !config.api?.endpoint || !config.api?.token) {
    throw new CliError(
      "Missing API config\nPlease add an API config to your sb-types.config.cjs file"
    );
  }
  registerSecret(config.api.token);

  if (
    !Array.isArray(config.datasources) ||
    !config.datasources.length ||
    config.datasources.some((datasource) => !datasource?.name || typeof datasource.name !== "string")
  ) {
    throw new CliError(
      "Missing datasources\nPlease add a list of datasources, each with a name, to your sb-types.config.cjs file"
    );
  }

  logger.info("Fetching datasources...");

  // 1. Fetch every datasource. Any failure stops the run before a file is touched.
  const cv = config.cache_validation || new Date().toISOString();
  const results = await Promise.allSettled(
    config.datasources.map((datasource) =>
      fetchStoryblokDatasource(config.api.endpoint, config.api.token, {
        datasource: datasource.name,
        per_page: datasource.amount || 250,
        cv,
      })
    )
  );

  const failures = results.flatMap((result) =>
    result.status === "rejected"
      ? [formatError(result.reason)]
      : []
  );
  if (failures.length) throw new CliError(failures.join("\n"));

  // 2. Build the output, grouped by resolved path.
  const outputs = new Map<string, OutputFile>();

  results.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    const datasource = config.datasources[index];
    logger.success(`Datasource ${datasource.name} fetched!`);

    const fullPath = config.outputPath || DEFAULT_OUTPUT_PATH;
    const fileName = datasource.outputFile || path.basename(fullPath);
    const displayPath = `${path.dirname(fullPath)}/${fileName}`;
    // path.join, not resolve: an absolute outputPath has always landed under the current folder.
    const filePath = path.join(process.cwd(), displayPath);

    const entry = { name: datasource.name, data: parseDatasourceResponse(result.value, datasource.name) };
    const output = outputs.get(filePath);
    if (output) output.datasources.push(entry);
    else outputs.set(filePath, { displayPath, filePath, datasources: [entry] });
  });

  // 3. Format everything before writing anything.
  const files = await Promise.all(
    [...outputs.values()].map(async ({ displayPath, filePath, datasources }) => {
      const content = `
        // Generated by ${getName()}: ${new Date().toISOString()}

        ${datasources.map((ds) => `// Datasource: ${ds.name}${ds.data}\n`).join("\n")}
      `;

      try {
        return {
          displayPath,
          filePath,
          content: options.prettier ? await prettierFormat(content) : content,
        };
      } catch (error) {
        throw new CliError(`Could not format ${displayPath}: ${(error as Error).message}`);
      }
    })
  );

  // 4. Write. Output is always overwritten.
  writeFiles(files);
  for (const { displayPath } of files) {
    logger.success(`Datasource written to ${displayPath}`);
  }
};
