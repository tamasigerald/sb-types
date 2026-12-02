import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { configFile, createProject, removeProjects, runCli, startFakeStoryblok } from "./helpers.mjs";

const TOKEN = "secret-token-123";

describe("--check", () => {
  let server;

  beforeEach(async () => {
    server = await startFakeStoryblok({ colors: ["red", "blue"], sizes: ["s", "m"] });
  });

  afterEach(async () => {
    await server.close();
    removeProjects();
  });

  const project = (files = {}) =>
    createProject({
      "sb-types.config.cjs": configFile({
        endpoint: server.endpoint,
        token: TOKEN,
        datasources: [{ name: "colors" }, { name: "sizes", outputFile: "sizes.ts" }],
      }),
      ...files,
    });

  const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");

  /** Every file in the project, with its content, to prove nothing changed. */
  const snapshot = (dir) => {
    const out = {};
    const walk = (current) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.name === "node_modules") continue;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else out[path.relative(dir, full)] = fs.readFileSync(full, "utf8");
      }
    };
    walk(dir);
    return out;
  };

  for (const [label, args] of [
    ["no formatter", []],
    ["prettier", ["--format", "prettier"]],
    ["biome", ["--format", "biome"]],
  ]) {
    test(`exits 0 when every file is current (${label})`, async () => {
      const dir = project();
      assert.equal((await runCli(dir, args)).code, 0);
      const before = snapshot(dir);

      const result = await runCli(dir, [...args, "--check"]);

      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(snapshot(dir), before);
    });

    test(`exits 1 and lists missing and outdated files (${label})`, async () => {
      const dir = project();
      await runCli(dir, args);
      fs.writeFileSync(path.join(dir, "types/sizes.ts"), "// edited\n");
      fs.rmSync(path.join(dir, "types/sb-types.ts"));
      const before = snapshot(dir);

      const result = await runCli(dir, [...args, "--check"]);

      assert.equal(result.code, 1);
      assert.match(result.stderr, /types\/sb-types\.ts \(missing\)/);
      assert.match(result.stderr, /types\/sizes\.ts \(outdated\)/);
      assert.doesNotMatch(result.stderr, new RegExp(TOKEN));
      assert.deepEqual(snapshot(dir), before);
    });
  }

  test("a formatter option that differs from generation is outdated", async () => {
    const dir = project();
    await runCli(dir, []);

    const result = await runCli(dir, ["--check", "--format", "prettier"]);

    assert.equal(result.code, 1);
    assert.match(result.stderr, /outdated/);
  });

  test("lists only the files that differ", async () => {
    const dir = project();
    await runCli(dir, []);
    server.requests.length = 0;
    fs.appendFileSync(path.join(dir, "types/sb-types.ts"), "// extra\n");

    const result = await runCli(dir, ["--check"]);

    assert.equal(result.code, 1);
    assert.match(result.stderr, /types\/sb-types\.ts \(outdated\)/);
    assert.doesNotMatch(result.stderr, /sizes\.ts/);
  });

  test("a missing config exits 1 and creates no template", async () => {
    const dir = createProject({});

    const result = await runCli(dir, ["--check"]);

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Config file not found/);
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name !== "node_modules"), []);
  });

  test("a failing fetch exits 1 and writes nothing", async () => {
    const dir = createProject({
      "sb-types.config.cjs": configFile({
        endpoint: server.endpoint,
        token: TOKEN,
        datasources: [{ name: "missing" }],
      }),
    });

    const result = await runCli(dir, ["--check"]);

    assert.equal(result.code, 1);
    assert.ok(!fs.existsSync(path.join(dir, "types")));
  });

  test("output has no time or version, so unchanged data gives identical files", async () => {
    const dir = project();
    await runCli(dir, []);
    const first = read(dir, "types/sb-types.ts");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await runCli(dir, []);

    assert.equal(read(dir, "types/sb-types.ts"), first);
    assert.doesNotMatch(first, /\d{4}-\d\d-\d\d|\d+\.\d+\.\d+/);
  });

  test("help says to use the same formatter option", async () => {
    const result = await runCli(project(), ["--help"]);

    assert.match(result.stdout, /--check/);
    assert.match(result.stdout, /same\s+formatter\s+option/);
  });
});
