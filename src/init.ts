import fs from "node:fs";
import path from "node:path";

import { DEFAULT_OUTPUT_PATH } from "@/constants";
import {
  CliError,
  assertUniqueTypeNames,
  checkConfigFile,
  formatError,
  fetchStoryblokDatasource,
  getName,
  getProgramOptions,
  getTypeName,
  getFormatterName,
  getUse,
  loadFormatter,
  parseDatasourceResponse,
  registerSecret,
} from "@/utils";

type OutputFile = {
  /** Path as shown to the user */
  displayPath: string;
  /** Absolute path */
  filePath: string;
  datasources: { name: string; typeName: string; data: string }[];
};

/**
 * `realpath` of the deepest folder that exists, with the missing rest appended as is.
 * `native` hands the path to the system as written: the system follows a link before a
 * following `..`, while the plain version would drop `link/..` as text first.
 */
const realPathOrSelf = (target: string, displayPath: string): string => {
  try {
    return fs.realpathSync.native(target);
  } catch (error) {
    const parent = path.dirname(target);
    const name = path.basename(target);
    // A `..` after a folder the system cannot follow stops the run, with the real reason.
    if (name === "..") {
      const reason =
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? "a link goes up from a folder that does not exist"
          : (error as Error).message;
      throw new CliError(`Could not write ${displayPath}: ${reason}`);
    }
    return parent === target ? target : path.join(realPathOrSelf(parent, displayPath), name);
  }
};

const MAX_LINKS = 40;

/**
 * The file a path finally points to: every link in the chain is followed, even one whose
 * target does not exist yet, so the link stays and the file it points to is the one written.
 */
const realTarget = (displayPath: string, filePath: string) => {
  let current = filePath;
  for (let hops = 0; hops < MAX_LINKS; hops++) {
    const candidate = path.join(realPathOrSelf(path.dirname(current), displayPath), path.basename(current));
    let link: string;
    try {
      link = fs.readlinkSync(candidate);
    } catch {
      return candidate; // not a link, or missing
    }
    // Joined with "/" and not normalized: a `..` after a linked folder must reach the system as is.
    current = path.isAbsolute(link) ? link : `${path.dirname(candidate)}/${link}`;
  }
  throw new CliError(`Could not write ${displayPath}: too many levels of links`);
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
      const { filePath } = file;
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
  const formatterName = getFormatterName(options);
  const config = await checkConfigFile({ createTemplate: !options.check });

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

  // A missing formatter is known without a request: fail before fetching.
  const formatter = loadFormatter(formatterName);

  // Invalid or reserved type names are known without a request: fail before fetching.
  const typeNames = config.datasources.map(getTypeName);
  const uses = config.datasources.map(getUse);

  logger.info("Fetching datasources...");

  // 1. Fetch every datasource. Any failure stops the run before a file is touched.
  const cv = config.cache_validation || new Date().toISOString();
  const results = await Promise.allSettled(
    config.datasources.map((datasource) =>
      fetchStoryblokDatasource(config.api.endpoint, config.api.token, {
        datasource: datasource.name,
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
    // Links are followed before grouping: outputs that end in the same file become one.
    const filePath = realTarget(displayPath, path.join(process.cwd(), displayPath));

    const typeName = typeNames[index];
    const data = parseDatasourceResponse(result.value, { name: datasource.name, typeName, use: uses[index] });
    const entry = { name: datasource.name, typeName, data };
    const output = outputs.get(filePath);
    if (output) output.datasources.push(entry);
    else outputs.set(filePath, { displayPath, filePath, datasources: [entry] });
  });

  for (const { displayPath, datasources } of outputs.values()) {
    assertUniqueTypeNames(datasources, displayPath);
  }

  // 3. Format everything before writing anything.
  const files = await Promise.all(
    [...outputs.values()].map(async ({ displayPath, filePath, datasources }) => {
      const content = `
        // Generated by ${getName()}

        ${datasources.map((ds) => `// Datasource: ${ds.name}${ds.data}\n`).join("\n")}
      `;

      try {
        return {
          displayPath,
          filePath,
          content: formatter ? await formatter.format(content, filePath) : content,
        };
      } catch (error) {
        throw new CliError(`Could not format ${displayPath}: ${(error as Error).message}`);
      }
    })
  );

  // 4. Check mode compares and writes nothing.
  if (options.check) {
    const stale = files.flatMap(({ displayPath, filePath, content }) => {
      const existing = statFile(filePath) ? fs.readFileSync(filePath, "utf8") : null;
      if (existing === null) return [`${displayPath} (missing)`];
      return existing === content ? [] : [`${displayPath} (outdated)`];
    });
    if (stale.length) {
      throw new CliError(
        `Generated types are not up to date:\n${stale.map((line) => `  ${line}`).join("\n")}\nRun ${getName()} again, with the same formatter option, to update them.`
      );
    }
    logger.success("Generated types are up to date.");
    return;
  }

  // 5. Write. Output is always overwritten.
  writeFiles(files);
  for (const { displayPath } of files) {
    logger.success(`Datasource written to ${displayPath}`);
  }
};
