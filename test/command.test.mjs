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

describe("sb-types command", () => {
  let server;

  beforeEach(async () => {
    server = await startFakeStoryblok({
      colors: ["red", "blue", "green"],
      "global-translations": ["Hello", "Bye"],
    });
  });

  afterEach(async () => {
    await server.close();
    removeProjects();
  });

  const project = () =>
    createProject({
      "sb-types.config.cjs": configFile({
        endpoint: server.endpoint,
        token: TOKEN,
        datasources: [{ name: "colors" }, { name: "global-translations" }],
      }),
    });

  test("-p -o writes valid, formatted types that compile", async () => {
    const dir = project();

    const result = await runCli(dir, ["-p", "-o"]);

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Datasource colors fetched!/);
    assert.match(result.stdout, /Datasource global-translations fetched!/);
    assert.match(result.stdout, /overwritten to \.\/types\/sb-types\.ts/);

    const output = fs.readFileSync(path.join(dir, "types/sb-types.ts"), "utf8");
    assert.match(output, /export type Colors = 'blue' \| 'green' \| 'red';/);
    assert.match(output, /export type GlobalTranslations = 'Bye' \| 'Hello';/);

    assert.deepEqual(
      server.requests.map((r) => [r.path, r.params.datasource]),
      [
        ["/datasource_entries", "colors"],
        ["/datasource_entries", "global-translations"],
      ]
    );
    assert.ok(server.requests.every((r) => r.params.token === TOKEN));

    fs.writeFileSync(
      path.join(dir, "usage.ts"),
      [
        'import type { Colors, GlobalTranslations } from "./types/sb-types";',
        'export const ok: Colors = "red";',
        'export const ok2: GlobalTranslations = "Hello";',
        '// @ts-expect-error not a datasource entry',
        'export const bad: Colors = "purple";',
      ].join("\n")
    );
    const compiled = await typeCheck(dir, ["usage.ts"]);
    assert.equal(compiled.code, 0, compiled.output);
  });

  test("-env reads the token from the given environment file", async () => {
    const dir = createProject({
      "sb-types.config.cjs": `module.exports = {
  api: { endpoint: ${JSON.stringify(server.endpoint)}, token: process.env.STORYBLOK_TOKEN },
  datasources: [{ name: "colors" }],
};
`,
      ".env.local": "STORYBLOK_TOKEN=from-env-local\n",
    });

    const result = await runCli(dir, ["-p", "-o", "-env", ".env.local"]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].params.token, "from-env-local");

    const output = fs.readFileSync(path.join(dir, "types/sb-types.ts"), "utf8");
    assert.match(output, /export type Colors = 'blue' \| 'green' \| 'red';/);

    fs.writeFileSync(
      path.join(dir, "usage.ts"),
      'import type { Colors } from "./types/sb-types";\nexport const c: Colors = "blue";\n'
    );
    const compiled = await typeCheck(dir, ["usage.ts"]);
    assert.equal(compiled.code, 0, compiled.output);
  });
});
