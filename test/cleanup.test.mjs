import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { CLI, createProject, removeProjects, runCli, startFakeStoryblok } from "./helpers.mjs";

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(path.dirname(CLI), "..", "package.json"), "utf8")
);

describe("package metadata", () => {
  test("removed packages are gone and commander stays", () => {
    for (const name of ["clear", "@types/clear", "figlet", "mkdirp", "chalk", "dotenv"]) {
      assert.equal(pkg.dependencies?.[name], undefined, name);
      assert.equal(pkg.devDependencies?.[name], undefined, name);
    }
    assert.ok(pkg.dependencies.commander);
  });

  test("minimum Node version is 24.11.0", () => {
    assert.equal(pkg.engines.node, ">=24.11.0");
  });
});

describe("terminal output", () => {
  test("--version prints only the version", async () => {
    const dir = createProject({});
    const result = await runCli(dir, ["--version"]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, `${pkg.version}\n`);
    assert.equal(result.stderr, "");
  });

  test("--help describes the real command and options", async () => {
    const dir = createProject({});
    const result = await runCli(dir, ["--help"]);

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^Usage: sb-types \[options\]/);
    assert.match(result.stdout, /Generate TypeScript types from Storyblok datasources/);
    assert.doesNotMatch(result.stdout, /example CLI/);
    for (const flag of ["-o, --overwrite", "-e, --env-path <path>", "-p, --prettier"]) {
      assert.ok(result.stdout.includes(flag), flag);
    }
  });

  test("a run neither clears the terminal nor prints a banner", async () => {
    const server = await startFakeStoryblok({ colors: ["red"] });
    try {
      const dir = createProject({
        "sb-types.config.cjs": `module.exports = { api: { endpoint: ${JSON.stringify(server.endpoint)}, token: "t" }, datasources: [{ name: "colors" }] };\n`,
      });
      const result = await runCli(dir, ["-o"]);

      assert.equal(result.code, 0, result.stderr);
      // No ANSI escape sequences at all: no clear screen, no colors.
      assert.doesNotMatch(result.stdout + result.stderr, /\u001b/);
      assert.doesNotMatch(result.stdout, /version:/);
      assert.doesNotMatch(result.stdout, /\|_/);
      assert.ok(fs.existsSync(path.join(dir, "types/sb-types.ts")));
    } finally {
      await server.close();
      removeProjects();
    }
  });
});

describe("environment file", () => {
  let server;

  beforeEach(async () => {
    server = await startFakeStoryblok({ colors: ["red", "blue"] });
  });

  afterEach(async () => {
    await server.close();
    removeProjects();
  });

  const envProject = (files = {}) =>
    createProject({
      "sb-types.config.cjs": `module.exports = {
  api: { endpoint: ${JSON.stringify(server.endpoint)}, token: process.env.STORYBLOK_TOKEN },
  datasources: [{ name: "colors" }],
};
`,
      ...files,
    });

  test(".env loads by default", async () => {
    const dir = envProject({ ".env": "STORYBLOK_TOKEN=from-default\n" });
    const result = await runCli(dir, ["-o"]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests[0].params.token, "from-default");
  });

  test("a missing default .env is allowed", async () => {
    const dir = envProject();
    const result = await runCli(dir, ["-o"], { STORYBLOK_TOKEN: "from-process" });

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests[0].params.token, "from-process");
  });

  for (const flag of ["-e", "--env-path", "-env"]) {
    test(`${flag} loads the chosen file`, async () => {
      const dir = envProject({ ".env.local": "STORYBLOK_TOKEN=from-local\n" });
      const result = await runCli(dir, ["-o", flag, ".env.local"]);

      assert.equal(result.code, 0, result.stderr);
      assert.equal(server.requests[0].params.token, "from-local");
    });

    test(`${flag} with a missing file exits with code 1`, async () => {
      const dir = envProject({ ".env": "STORYBLOK_TOKEN=from-default\n" });
      const result = await runCli(dir, ["-o", flag, ".env.nope"]);

      assert.equal(result.code, 1);
      assert.match(result.stderr, /\.env\.nope/);
      assert.equal(server.requests.length, 0);
      assert.ok(!fs.existsSync(path.join(dir, "types/sb-types.ts")));
    });
  }

  for (const args of [["-e", ""], ["--env-path="]]) {
    test(`${args.join(" ")} (an empty name) exits with code 1`, async () => {
      const dir = envProject({ ".env": "STORYBLOK_TOKEN=from-default\n" });
      const result = await runCli(dir, ["-o", ...args]);

      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /Could not load env file/);
      assert.equal(server.requests.length, 0);
    });
  }

  test("existing environment variables win over the file", async () => {
    const dir = envProject({ ".env": "STORYBLOK_TOKEN=from-file\n" });
    const result = await runCli(dir, ["-o"], { STORYBLOK_TOKEN: "from-process" });

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests[0].params.token, "from-process");
  });
});
