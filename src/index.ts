#!/usr/bin/env node

import { existsSync } from "node:fs";

import { init } from "@/init";
import { initProgram } from "@/program";
import { getProgramOptions, logger } from "@/utils";

global.logger = logger;

await initProgram();

const { envPath } = getProgramOptions();
const envFile = envPath || ".env";

// A missing default `.env` is fine; a file chosen with `-e` must exist.
// Variables that already exist in the environment are never overridden.
if (envPath || existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    logger.error(
      `Could not load env file ${envFile}: ${(error as Error).message}`
    );
    process.exit(1);
  }
}

const isDev = process.env.NODE_ENV === "development";

if (isDev) {
  logger.info("Running in development mode");
}

await init();

export { ConfigOptions } from "@/types";
