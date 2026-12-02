import { Command } from "commander";
import clear from "clear";
import figlet from "figlet";

import { getName, getVersion, logger } from "@/utils";

export const program = new Command();

export const initProgram = async () => {
  clear();

  logger.info(figlet.textSync(getName(), { horizontalLayout: "full" }), true);
  logger.info(`version: ${getVersion()}`, true);

  program
    .version(getVersion())
    .description("An example CLI for managing a directory")
    .option("-o, --overwrite", "overwrite the output file")
    .option("-e, --env-path <path>", "path to the env file")
    .option("-p, --prettier", "prettier print the output file");

  // Commander 13+ rejects multi-letter short flags, so keep the old
  // `-env <path>` form working by mapping it to `--env-path`.
  const argv = process.argv.map((arg) => (arg === "-env" ? "--env-path" : arg));

  program.parse(argv);
};
