import fs from "node:fs";
import path from "node:path";

import { ConfigOptions } from "@/types";
import { CONFIG_FILENAME } from "@/constants";
import { development, production } from "@/mocks";
import { CliError, errorMessage, isDev } from "@/utils";

const configPath = () => path.join(process.cwd(), CONFIG_FILENAME);

// Only called for a file that exists: a failure to load it is an error, never "missing".
export const getFile = async (filePath: string) => {
  try {
    const file = await import(filePath);
    return file.default as ConfigOptions;
  } catch (error) {
    throw new CliError(
      `Could not load ${CONFIG_FILENAME}: ${errorMessage(error)}. The file was left unchanged.`
    );
  }
};

// check if the config file exists in the current working directory, else create it
export const checkConfigFile = async ({ createTemplate = true } = {}): Promise<ConfigOptions> => {
  logger.info("Checking config file...");
  const filePath = configPath();

  if (!fs.existsSync(filePath)) {
    // Check mode writes nothing, not even the template.
    if (!createTemplate) {
      throw new CliError(`Config file not found: ${CONFIG_FILENAME}. Nothing was written.`);
    }
    // The template is written as is: creating it never needs a formatter.
    fs.writeFileSync(filePath, !isDev() ? production : development);

    throw new CliError(
      `Config file not found. Created ${CONFIG_FILENAME}, please fill in the required fields and run again.`
    );
  }

  const config = await getFile(filePath);

  if (typeof config !== "object" || config === null) {
    throw new CliError(
      `Could not load ${CONFIG_FILENAME}: it must export a config object (module.exports = { ... }). The file was left unchanged.`
    );
  }

  logger.success("Config file found!");
  return config;
};
