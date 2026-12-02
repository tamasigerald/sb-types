import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { Options } from "prettier";

import { DEFAULT_PRETTIER_CONFIG } from "@/constants";
import { CliError, errorMessage } from "@/utils/errors";
import type { ProgramOptions } from "@/types";

export const FORMATTERS = ["prettier", "biome"] as const;

export type FormatterName = (typeof FORMATTERS)[number];

export type Formatter = {
  name: FormatterName;
  /** Formats `code` as the settings of the consumer's project say for `filePath`. */
  format: (code: string, filePath: string) => Promise<string>;
};

/**
 * The formatter the options ask for, or `undefined` for none. `-p` is a shortcut for
 * `--format prettier`. An unknown formatter and `-p` with `--format biome` are errors.
 */
export const getFormatterName = ({ format, prettier }: Pick<ProgramOptions, "format" | "prettier">) => {
  if (format !== undefined && !FORMATTERS.includes(format as FormatterName)) {
    throw new CliError(`Unknown formatter "${format}": use one of ${FORMATTERS.join(", ")}`);
  }
  if (prettier && format !== undefined && format !== "prettier") {
    throw new CliError(`-p, --prettier cannot be combined with --format ${format}`);
  }
  return prettier ? "prettier" : (format as FormatterName | undefined);
};

/** A `require` that looks in the project the command runs in, never in this package's own folder. */
const projectRequire = () => createRequire(path.join(process.cwd(), "noop.cjs"));

const missing = (name: FormatterName, packageName: string, cause: unknown) => {
  const reason = (cause as NodeJS.ErrnoException | undefined)?.code === "MODULE_NOT_FOUND" ? "is not installed in this project" : `could not be loaded: ${errorMessage(cause)}`;
  return new CliError(
    `Could not format with ${name}: ${packageName} ${reason}.\nInstall it with: npm install --save-dev ${packageName}`
  );
};

const loadPrettier = (): Formatter => {
  let prettier: typeof import("prettier");
  try {
    prettier = projectRequire()("prettier");
  } catch (error) {
    throw missing("prettier", "prettier", error);
  }

  return {
    name: "prettier",
    format: async (code, filePath) => {
      // The settings that apply to the output file, as for any other file of the project. Prettier's
      // own command reads `.editorconfig` too, so this does as well.
      const config = await prettier.resolveConfig(filePath, { editorconfig: true });
      const options: Options = config
        ? { ...config, parser: "typescript", filepath: filePath }
        : DEFAULT_PRETTIER_CONFIG;
      return prettier.format(code, options);
    },
  };
};

const loadBiome = (): Formatter => {
  let bin: string;
  try {
    const manifest = projectRequire().resolve("@biomejs/biome/package.json");
    const { bin: binPath } = JSON.parse(readFileSync(manifest, "utf8")) as { bin: string | Record<string, string> };
    bin = path.join(path.dirname(manifest), typeof binPath === "string" ? binPath : binPath.biome);
  } catch (error) {
    throw missing("biome", "@biomejs/biome", error);
  }

  return {
    name: "biome",
    // The code goes in through standard input and comes back through standard output: no file is
    // written and no shell is involved. Biome finds the project's settings from the current folder.
    // A path Biome ignores comes back unchanged, which is valid output as it is.
    format: (code, filePath) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [bin, "format", `--stdin-file-path=${filePath}`], {
          stdio: ["pipe", "pipe", "pipe"],
          shell: false,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
        child.stdin.on("error", () => {}); // a Biome that exits early: the exit code tells why
        child.on("error", (error) => reject(new Error(`could not run biome: ${error.message}`)));
        child.on("close", (exitCode) => {
          if (exitCode === 0) {
            // Never an empty file: valid output goes in, so something must come out.
            return code.trim() && !stdout.trim() ? reject(new Error("biome returned no output")) : resolve(stdout);
          }
          reject(new Error(stderr.trim() || stdout.trim() || `biome exited with code ${exitCode}`));
        });
        child.stdin.end(code);
      }),
  };
};

/** Loads the chosen formatter from the project the command runs in. Only that one is loaded. */
export const loadFormatter = (name: FormatterName | undefined): Formatter | undefined => {
  if (name === "prettier") return loadPrettier();
  if (name === "biome") return loadBiome();
  return undefined;
};
