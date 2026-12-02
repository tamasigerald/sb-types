#!/usr/bin/env node

import { existsSync } from "node:fs";

import { init } from "@/init";
import { initProgram } from "@/program";
import { CliError, formatError, getProgramOptions, logger, registerEnvSecrets } from "@/utils";

global.logger = logger;

const main = async () => {
  await initProgram();

  const { envPath } = getProgramOptions();
  const envFile = envPath ?? ".env";

  // A missing default `.env` is fine; a file chosen with `-e` must exist, even if the name is empty.
  // Variables that already exist in the environment are never overridden.
  if (envPath !== undefined || existsSync(envFile)) {
    try {
      process.loadEnvFile(envFile);
    } catch (error) {
      throw new CliError(
        `Could not load env file ${envFile}: ${(error as Error).message}`
      );
    }
  }

  // Before the config is imported: an error it throws must not show a token.
  registerEnvSecrets();

  const isDev = process.env.NODE_ENV === "development";

  if (isDev) {
    logger.info("Running in development mode");
  }

  await init();
};

// The one top-level error handler: a readable message on stderr and exit code 1.
try {
  await main();
} catch (error) {
  logger.error(formatError(error));
  process.exitCode = 1;
}

export { ConfigOptions } from "@/types";
