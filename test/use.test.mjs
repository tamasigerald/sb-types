import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";

import { configFile, createProject, removeProjects, runCli, startFakeStoryblok } from "./helpers.mjs";

const TOKEN = "secret-token-123";
const OLD = "// OLD CONTENT\n";
const servers = [];

after(async () => {
  await Promise.all(servers.map((server) => server.close()));
  removeProjects();
});

const setup = async (datasources, configured, options) => {
  const server = await startFakeStoryblok(datasources, options);
  servers.push(server);
  const dir = createProject({
    "sb-types.config.cjs": configFile({ endpoint: server.endpoint, token: TOKEN, datasources: configured }),
    "types/sb-types.ts": OLD,
  });
  return { server, dir };
};

const output = (dir) => fs.readFileSync(path.join(dir, "types/sb-types.ts"), "utf8");

describe("use", { concurrency: true }, () => {
  test("names are the default", async () => {
    const { dir } = await setup({ colors: ["Red", "Blue"] }, [{ name: "colors" }]);
    const result = await runCli(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Colors = 'Blue' \| 'Red';/);
  });

  test("use name gives names", async () => {
    const { dir } = await setup({ colors: ["Red"] }, [{ name: "colors", use: "name" }]);
    const result = await runCli(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Colors = 'Red';/);
  });

  test("use value gives base values, not dimension values", async () => {
    const { dir } = await setup({ colors: ["Red", "Blue"] }, [{ name: "colors", use: "value" }]);
    const result = await runCli(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Colors = 'blue' \| 'red';/);
    assert.ok(!output(dir).includes("dimension-"));
  });

  test("names and values mix across datasources", async () => {
    const { dir } = await setup({ colors: ["Red"], sizes: ["Big"] }, [
      { name: "colors", use: "value" },
      { name: "sizes" },
    ]);
    const result = await runCli(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Colors = 'red';/);
    assert.match(output(dir), /export type Sizes = 'Big';/);
  });

  test("values are escaped, deduplicated and sorted", async () => {
    const { dir } = await setup({ quotes: ["It's", "IT'S", "B\\x", "a"] }, [{ name: "quotes", use: "value" }]);
    const result = await runCli(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Quotes = 'a' \| 'b\\\\x' \| 'it\\'s';/);
  });

  test("an entry without the chosen text is reported with the datasource name", async () => {
    const body = '{"datasource_entries":[{"id":1,"name":"Red","value":null}]}';
    const { dir } = await setup({ colors: ["Red"] }, [{ name: "colors", use: "value" }], {
      respond: (_name, _params, path) => (path === "/datasource_entries" ? { status: 200, body, headers: { total: 1 } } : undefined),
    });
    const result = await runCli(dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Datasource "colors".*no `value` text/);
    assert.equal(output(dir), OLD);
  });

  test("an invalid use exits with 1, names the datasource and keeps the output", async () => {
    const { dir } = await setup({ colors: ["Red"], sizes: ["Big"] }, [
      { name: "colors" },
      { name: "sizes", use: "values" },
    ]);
    const result = await runCli(dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Datasource "sizes".*use/);
    assert.equal(output(dir), OLD);
  });

  for (const [title, expression, shown] of [
    ["a BigInt", "10n", "10n"],
    ["an object that contains itself", "(() => { const x = {}; x.x = x; return x; })()", "<ref"],
  ]) {
    test(`${title} as use is reported with the datasource name`, async () => {
      const server = await startFakeStoryblok({ sizes: ["Big"] });
      servers.push(server);
      const dir = createProject({
        "sb-types.config.cjs": `module.exports = {
          api: { endpoint: ${JSON.stringify(server.endpoint)}, token: ${JSON.stringify(TOKEN)} },
          datasources: [{ name: "sizes", use: ${expression} }],
          outputPath: "./types/sb-types.ts",
        };\n`,
        "types/sb-types.ts": OLD,
      });

      const result = await runCli(dir);

      assert.equal(result.code, 1);
      assert.match(result.stderr, new RegExp(`Datasource "sizes".*use.*${shown}`));
      assert.doesNotMatch(result.stderr, /Unexpected error|serialize/);
      assert.equal(output(dir), OLD);
    });
  }
});
