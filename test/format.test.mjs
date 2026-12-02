import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import {
  configFile,
  createProject,
  removeProjects,
  runCli,
  startFakeStoryblok,
  typeCheck,
} from "./helpers.mjs";

const TOKEN = "secret-token-123";
const OLD = "// OLD CONTENT\n";

describe("formatters", () => {
  let server;

  beforeEach(async () => {
    server = await startFakeStoryblok({ colors: ["red", "blue", "green"], sizes: ["s", "m"] });
  });

  afterEach(async () => {
    await server.close();
    removeProjects();
  });

  const project = (files = {}, options) =>
    createProject(
      {
        "sb-types.config.cjs": configFile({
          endpoint: server.endpoint,
          token: TOKEN,
          datasources: [{ name: "colors" }, { name: "sizes", outputFile: "sizes.ts" }],
        }),
        "types/sb-types.ts": OLD,
        "types/sizes.ts": OLD,
        ...files,
      },
      options
    );

  const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");

  const assertUntouched = (dir) => {
    assert.equal(read(dir, "types/sb-types.ts"), OLD);
    assert.equal(read(dir, "types/sizes.ts"), OLD);
  };

  const assertCompiles = async (dir) => {
    fs.writeFileSync(
      path.join(dir, "usage.ts"),
      [
        'import type { Colors } from "./types/sb-types";',
        'import type { Sizes } from "./types/sizes";',
        'export const color: Colors = "red";',
        'export const size: Sizes = "m";',
        '// @ts-expect-error not a datasource entry',
        'export const bad: Colors = "purple";',
      ].join("\n")
    );
    const compiled = await typeCheck(dir, ["usage.ts"]);
    assert.equal(compiled.code, 0, compiled.output);
  };

  describe("prettier", () => {
    test("--format prettier formats with the defaults when the project has no settings", async () => {
      const dir = project();

      const result = await runCli(dir, ["--format", "prettier"]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(read(dir, "types/sb-types.ts"), /export type Colors = 'blue' \| 'green' \| 'red';/);
      assert.match(read(dir, "types/sizes.ts"), /export type Sizes = 'm' \| 's';/);
      await assertCompiles(dir);
    });

    test("-p gives the same output as --format prettier", async () => {
      const long = project();
      const short = project();

      assert.equal((await runCli(long, ["--format", "prettier"])).code, 0);
      assert.equal((await runCli(short, ["-p"])).code, 0);

      for (const file of ["types/sb-types.ts", "types/sizes.ts"]) {
        assert.equal(read(short, file), read(long, file));
      }
    });

    test("-p with --format prettier is accepted", async () => {
      const dir = project();
      const result = await runCli(dir, ["-p", "--format", "prettier"]);
      assert.equal(result.code, 0, result.stderr);
    });

    test("the project's own settings are used", async () => {
      const dir = project({ ".prettierrc": JSON.stringify({ singleQuote: false, semi: false }) });

      const result = await runCli(dir, ["--format", "prettier"]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(read(dir, "types/sb-types.ts"), /export type Colors = "blue" \| "green" \| "red"\n/);
    });

    test("the project's .editorconfig is used", async () => {
      const dir = project({ ".editorconfig": "root = true\n\n[*]\nmax_line_length = 20\n" });

      const result = await runCli(dir, ["--format", "prettier"]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(read(dir, "types/sb-types.ts"), /export type Colors =\n\s+\| "blue"\n\s+\| "green"\n\s+\| "red";\n/);
    });

    test("settings for the output path apply", async () => {
      const dir = project({
        ".prettierrc": JSON.stringify({
          singleQuote: false,
          overrides: [{ files: "types/sizes.ts", options: { singleQuote: true } }],
        }),
      });

      const result = await runCli(dir, ["--format", "prettier"]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(read(dir, "types/sb-types.ts"), /"blue"/);
      assert.match(read(dir, "types/sizes.ts"), /'m' \| 's'/);
    });

    test("a failing Prettier gives a clear error and changes no file", async () => {
      const dir = project({ ".prettierrc": "{ not valid json" });

      const result = await runCli(dir, ["--format", "prettier"]);

      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /Could not format \.\/types\/[\w-]+\.ts: /);
      assert.ok(!result.stderr.includes(TOKEN));
      assertUntouched(dir);
    });

    test("a project without prettier gets an install hint, before any request, and no file changes", async () => {
      const dir = project({}, { install: ["@biomejs"] });

      for (const args of [["-p"], ["--format", "prettier"]]) {
        const result = await runCli(dir, args);

        assert.equal(result.code, 1, result.stdout);
        assert.match(result.stderr, /prettier is not installed in this project/);
        assert.match(result.stderr, /npm install --save-dev prettier/);
        assert.ok(!result.stderr.includes(TOKEN));
        assertUntouched(dir);
      }
      assert.equal(server.requests.length, 0);
    });

    test("only prettier is needed: biome is not loaded", async () => {
      const dir = project({}, { install: ["prettier"] });
      const result = await runCli(dir, ["--format", "prettier"]);
      assert.equal(result.code, 0, result.stderr);
    });
  });

  describe("biome", () => {
    test("--format biome formats with Biome's defaults when the project has no settings", async () => {
      const dir = project();

      const result = await runCli(dir, ["--format", "biome"]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(read(dir, "types/sb-types.ts"), /export type Colors = "blue" \| "green" \| "red";/);
      assert.match(read(dir, "types/sizes.ts"), /export type Sizes = "m" \| "s";/);
      await assertCompiles(dir);
    });

    test("the project's own settings are used", async () => {
      const dir = project({
        "biome.json": JSON.stringify({
          javascript: { formatter: { quoteStyle: "single", semicolons: "asNeeded" } },
        }),
      });

      const result = await runCli(dir, ["--format", "biome"]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(read(dir, "types/sb-types.ts"), /export type Colors = 'blue' \| 'green' \| 'red'\n/);
      await assertCompiles(dir);
    });

    test("the output path goes to Biome as an argument, not through a shell", async () => {
      const dir = project({
        "sb-types.config.cjs": configFile({
          endpoint: server.endpoint,
          token: TOKEN,
          datasources: [{ name: "colors", outputFile: "a b$(touch pwned).ts" }],
        }),
      });

      const result = await runCli(dir, ["--format", "biome"]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(read(dir, "types/a b$(touch pwned).ts"), /export type Colors = /);
      assert.ok(!fs.existsSync(path.join(dir, "pwned")));
      assert.ok(!fs.existsSync(path.join(dir, "types/pwned")));
    });

    test("a path that Biome ignores keeps the valid unformatted output", async () => {
      const dir = project({ "biome.json": JSON.stringify({ files: { includes: ["**", "!types"] } }) });

      const result = await runCli(dir, ["--format", "biome"]);

      assert.equal(result.code, 0, result.stderr);
      const output = read(dir, "types/sb-types.ts");
      assert.match(output, /^\s*\/\/ Generated by /);
      assert.match(output, /export type Colors = 'blue' \| 'green' \| 'red';/);
      // Not formatted: the template's indentation is still there.
      assert.match(output, /\n {8}\/\/ Datasource: colors/);
      await assertCompiles(dir);
    });

    describe("ignoring the output path", () => {
      const unformatted = /\n {8}\/\/ Datasource: colors/;
      const withoutOutput = (files) => {
        const dir = project(files);
        fs.rmSync(path.join(dir, "types"), { recursive: true });
        return dir;
      };

      // Known difference, documented in the README: Biome applies `files.includes` only to a file
      // that exists, so the first run formats the output and later runs leave it unformatted.
      test("files.includes ignores the output only once it exists, and --check then reports it outdated", async () => {
        const dir = withoutOutput({ "biome.json": JSON.stringify({ files: { includes: ["**", "!types"] } }) });

        assert.equal((await runCli(dir, ["--format", "biome"])).code, 0);
        const first = read(dir, "types/sb-types.ts");
        assert.doesNotMatch(first, unformatted);

        assert.equal((await runCli(dir, ["--format", "biome"])).code, 0);
        const second = read(dir, "types/sb-types.ts");
        assert.match(second, unformatted);
        assert.notEqual(second, first);

        fs.writeFileSync(path.join(dir, "types/sb-types.ts"), first);
        const check = await runCli(dir, ["--check", "--format", "biome"]);
        assert.equal(check.code, 1);
        assert.match(check.stderr, /types\/sb-types\.ts \(outdated\)/);
      });

      test("the VCS ignore file ignores the output from the first run, so the result is stable", async () => {
        const dir = withoutOutput({
          ".gitignore": "types\n",
          "biome.json": JSON.stringify({ vcs: { enabled: true, clientKind: "git", useIgnoreFile: true } }),
        });

        assert.equal((await runCli(dir, ["--format", "biome"])).code, 0);
        const first = read(dir, "types/sb-types.ts");
        assert.match(first, unformatted);

        assert.equal((await runCli(dir, ["--format", "biome"])).code, 0);
        assert.equal(read(dir, "types/sb-types.ts"), first);

        const check = await runCli(dir, ["--check", "--format", "biome"]);
        assert.equal(check.code, 0, check.stderr);
        await assertCompiles(dir);
      });
    });

    test("a failing Biome gives a clear error and changes no file", async () => {
      const dir = project({ "biome.json": JSON.stringify({ formatter: { indentWidth: "wide" } }) });

      const result = await runCli(dir, ["--format", "biome"]);

      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /Could not format \.\/types\/[\w-]+\.ts: .*indentWidth/s);
      assert.ok(!result.stderr.includes(TOKEN));
      assertUntouched(dir);
    });

    test("a Biome that returns nothing is an error, not an empty output file", async () => {
      const dir = project({
        "node_modules/@biomejs/biome/package.json": JSON.stringify({ name: "@biomejs/biome", bin: { biome: "bin.cjs" } }),
        "node_modules/@biomejs/biome/bin.cjs": "process.stdin.resume().on('end', () => process.exit(0));",
      }, { install: ["prettier"] });

      const result = await runCli(dir, ["--format", "biome"]);

      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /Could not format \.\/types\/[\w-]+\.ts: biome returned no output/);
      assertUntouched(dir);
    });

    test("a project without Biome gets an install hint, before any request, and no file changes", async () => {
      const dir = project({}, { install: ["prettier"] });

      const result = await runCli(dir, ["--format", "biome"]);

      assert.equal(result.code, 1, result.stdout);
      assert.match(result.stderr, /@biomejs\/biome is not installed in this project/);
      assert.match(result.stderr, /npm install --save-dev @biomejs\/biome/);
      assertUntouched(dir);
      assert.equal(server.requests.length, 0);
    });

    test("only Biome is needed: prettier is not loaded", async () => {
      const dir = project({}, { install: ["@biomejs"] });
      const result = await runCli(dir, ["--format", "biome"]);
      assert.equal(result.code, 0, result.stderr);
    });
  });

  describe("options", () => {
    test("an unknown formatter exits with 1 and changes no file", async () => {
      const dir = project();

      const result = await runCli(dir, ["--format", "dprint"]);

      assert.equal(result.code, 1, result.stdout);
      assert.match(result.stderr, /Unknown formatter "dprint": use one of prettier, biome/);
      assertUntouched(dir);
      assert.equal(server.requests.length, 0);
    });

    test("-p with --format biome exits with 1 and changes no file", async () => {
      const dir = project();

      for (const args of [["-p", "--format", "biome"], ["--format", "biome", "-p"]]) {
        const result = await runCli(dir, args);

        assert.equal(result.code, 1, result.stdout);
        assert.match(result.stderr, /-p, --prettier cannot be combined with --format biome/);
        assertUntouched(dir);
      }
      assert.equal(server.requests.length, 0);
    });

    test("without a formatter option the run works without either package and does not format", async () => {
      const dir = project({}, { install: [] });

      const result = await runCli(dir, []);

      assert.equal(result.code, 0, result.stderr);
      const output = read(dir, "types/sb-types.ts");
      assert.match(output, /export type Colors = 'blue' \| 'green' \| 'red';/);
      assert.match(output, /\n {8}\/\/ Datasource: colors/);
      await assertCompiles(dir);
    });

    test("--help lists the formatter option", async () => {
      const result = await runCli(project(), ["--help"]);

      assert.equal(result.code, 0, result.stderr);
      assert.ok(result.stdout.includes("--format <formatter>"));
      assert.ok(result.stdout.includes("-p, --prettier"));
    });

    test("a missing config creates the template without any formatter", async () => {
      const dir = createProject({}, { install: [] });

      for (const args of [["-p"], ["--format", "biome"]]) {
        fs.rmSync(path.join(dir, "sb-types.config.cjs"), { force: true });
        const result = await runCli(dir, args);

        assert.equal(result.code, 1);
        assert.match(result.stderr, /Config file not found/);
        assert.ok(fs.existsSync(path.join(dir, "sb-types.config.cjs")));
      }
    });
  });
});
