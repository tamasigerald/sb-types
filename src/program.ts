import { Command } from "commander";

import { getName, getVersion } from "@/utils";

export const program = new Command();

export const initProgram = async () => {
  program
    .name(getName())
    .version(getVersion())
    .description(
      "Generate TypeScript types from Storyblok datasources, as configured in sb-types.config.cjs"
    )
    .option(
      "-o, --overwrite",
      "accepted for compatibility; output files are always overwritten, so it has no extra effect"
    )
    .option(
      "-e, --env-path <path>",
      "env file to load variables from (-env also works); defaults to .env, which may be missing",
    )
    .option(
      "--check",
      "write nothing; exit with code 1 and list the output files that are missing or outdated (use the same formatter option as when generating)"
    )
    .option("-p, --prettier", "shortcut for --format prettier")
    .option(
      "--format <formatter>",
      "format the output files with the prettier or biome installed in your project (prettier, biome); without it nothing is formatted"
    );

  // Commander 13+ rejects multi-letter short flags, so keep the old
  // `-env <path>` form working by mapping it to `--env-path`.
  const argv = process.argv.map((arg) => (arg === "-env" ? "--env-path" : arg));

  program.parse(argv);
};
