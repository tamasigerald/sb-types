import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";

import {
  CLI,
  configFile,
  createProject,
  removeProjects,
  runCli,
  startFakeStoryblok,
  typeCheck,
} from "./helpers.mjs";

const TOKEN = "secret-token-123";
const OLD = "// OLD CONTENT\n";

const servers = [];

after(async () => {
  await Promise.all(servers.map((server) => server.close()));
  removeProjects();
});

/** A fake server and a project that fetches from it. */
const setup = async (datasources, options, configured = Object.keys(datasources).map((name) => ({ name }))) => {
  const server = await startFakeStoryblok(datasources, options);
  servers.push(server);
  const dir = createProject({
    "sb-types.config.cjs": configFile({ endpoint: server.endpoint, token: TOKEN, datasources: configured }),
    "types/sb-types.ts": OLD,
  });
  return { server, dir };
};

const names = (count, prefix = "entry") => Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);

const output = (dir) => fs.readFileSync(path.join(dir, "types/sb-types.ts"), "utf8");

const assertFailure = (dir, result, stderr) => {
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stderr, stderr);
  assert.equal(output(dir), OLD, "existing output is unchanged");
  assert.ok(!(result.stdout + result.stderr).includes(TOKEN), "token is not shown");
};

/** Compiles `lines` against the generated file, which exports `imports`. */
const compile = (dir, imports, lines) => {
  fs.writeFileSync(
    path.join(dir, "usage.ts"),
    [`import type { ${imports.join(", ")} } from "./types/sb-types";`, ...lines].join("\n")
  );
  return typeCheck(dir, ["usage.ts"]);
};

const assertCompiles = async (dir, imports, lines) => {
  const compiled = await compile(dir, imports, lines);
  assert.equal(compiled.code, 0, compiled.output);
};

describe("escaping", { concurrency: true }, () => {
  const texts = [
    "it's",
    "back\\slash",
    'say "hi"',
    "line\nbreak",
    "tab\there",
    "carriage\rreturn",
    "nul\u0000byte",
    "bell\u0007",
    "delete\u007fchar",
    "c1\u0080\u0085\u009fchars",
    "sep arator ",
    "ends with \\",
    "\\'",
    "'; export const x = 1; '",
    "emoji \u{1F600}",
    "lone \ud800 surrogate",
    "${not} `a` template",
  ];

  test("original text is accepted and other text is rejected, without a formatter", async () => {
    const { dir } = await setup({ colors: texts });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    const literal = (text) => JSON.stringify(text);
    await assertCompiles(dir, ["Colors"], [
      ...texts.map((text, i) => `export const ok${i}: Colors = ${literal(text)};`),
      ...texts.flatMap((text, i) => [
        "// @ts-expect-error not an entry",
        `export const near${i}: Colors = ${literal(`${text}x`)};`,
      ]),
      "// @ts-expect-error not an entry",
      `export const unescaped: Colors = ${literal("back\\\\slash")};`,
      "// @ts-expect-error not an entry",
      `export const quote: Colors = ${literal("its")};`,
    ]);
  });

  test("no control character is written raw into the file", async () => {
    const { dir } = await setup({ colors: texts });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(output(dir), /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/);
  });

  test("the file holds exactly the entries, nothing injected", async () => {
    const { dir } = await setup({ colors: ["'; export const x = 1; '"] });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(output(dir), /^export const/m);
    await assertCompiles(dir, ["Colors"], [
      "// @ts-expect-error `x` is not exported",
      'import { x } from "./types/sb-types";',
    ]);
  });
});

describe("union types", { concurrency: true }, () => {
  test("duplicates are removed and the sort order is kept", async () => {
    const { dir } = await setup({ colors: ["b", "a", "b", "B", "a", "ä", "10", "9"] });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Colors = '10' \| '9' \| 'B' \| 'a' \| 'b' \| 'ä';/);
  });

  test("an empty datasource becomes never", async () => {
    const { server, dir } = await setup({ empty: [], colors: ["red"] });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Empty = never;/);
    await assertCompiles(dir, ["Empty", "Colors"], [
      "export const isNever: [Empty] extends [never] ? true : false = true;",
      "// @ts-expect-error no value is valid",
      'export const bad: Empty = "red";',
      'export const ok: Colors = "red";',
    ]);
    assert.deepEqual(
      server.requests.filter(({ path }) => path === "/datasources").length,
      1,
      "only the empty datasource is looked up"
    );
  });

  test("the datasource list is not requested when there are entries", async () => {
    const { server, dir } = await setup({ colors: ["red"] });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.ok(server.requests.every(({ path }) => path === "/datasource_entries"));
  });
});

describe("unknown datasource", { concurrency: true }, () => {
  test("a name found on a later page of the list becomes never", async () => {
    const list = [...names(1199, "other"), "empty", ...names(300, "more")];
    const { server, dir } = await setup({ empty: [] }, { list });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Empty = never;/);
    const lookups = server.requests.filter(({ path }) => path === "/datasources");
    assert.deepEqual(lookups.map(({ params }) => [params.per_page, params.page, params.token]), [
      ["1000", "1", TOKEN],
      ["1000", "2", TOKEN],
    ]);
  });

  test("the lookup stops at the page that holds the name", async () => {
    const { server, dir } = await setup({ empty: [] }, { list: ["empty", ...names(1500)] });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.filter(({ path }) => path === "/datasources").length, 1);
  });

  test("the display name of a datasource in the list is not accepted", async () => {
    const { dir } = await setup({ "Display empty": [] }, { list: ["empty"] }, [
      { name: "Display empty", typeName: "Empty" },
    ]);

    assertFailure(dir, await runCli(dir), /"Display empty".*does not exist in this space/);
  });

  test("an unknown name that Storyblok answers with an empty list is an error", async () => {
    const { server, dir } = await setup({ colors: ["red"] }, { unknownIsEmpty: true }, [{ name: "colros" }]);

    assertFailure(dir, await runCli(dir), /"colros".*does not exist in this space/);
    assert.equal(server.requests.filter(({ path }) => path === "/datasources").length, 1);
  });

  test("an unknown name that is missing from every page is an error", async () => {
    const { server, dir } = await setup({}, { list: names(2500), unknownIsEmpty: true }, [{ name: "colros" }]);

    assertFailure(dir, await runCli(dir), /"colros".*does not exist in this space/);
    assert.deepEqual(
      server.requests.filter(({ path }) => path === "/datasources").map(({ params }) => params.page),
      ["1", "2", "3"]
    );
  });

  test("an unknown name that Storyblok answers with 404 is an error", async () => {
    const { dir } = await setup({ colors: ["red"] }, {}, [{ name: "colros" }]);

    assertFailure(dir, await runCli(dir), /"colros".*HTTP 404/);
  });

  test("an unknown datasource next to a known one fails the run", async () => {
    const { dir } = await setup({ colors: ["red"], empty: [] }, { unknownIsEmpty: true }, [
      { name: "colors" },
      { name: "empty" },
      { name: "colros" },
    ]);

    assertFailure(dir, await runCli(dir), /"colros".*does not exist in this space/);
  });

  for (const [title, respond, stderr] of [
    ["a server error", () => ({ status: 500, body: "boom" }), /"empty".*list could not be checked.*HTTP 500/],
    ["a wrong token", () => ({ status: 401, body: "{}" }), /"empty".*list could not be checked.*HTTP 401.*token/],
    ["invalid JSON", () => ({ status: 200, body: "<html>" }), /"empty".*list could not be checked.*not valid JSON/],
    [
      "a wrong shape",
      () => ({ status: 200, body: '{"datasources":[{"id":1}]}', headers: { total: 1 } }),
      /"empty".*list could not be checked.*unexpected response shape/,
    ],
    ["a missing total header", () => ({ headers: { total: null } }), /"empty".*list could not be checked.*`total` header/],
    ["a dropped connection", () => ({ dropAfterHeaders: true }), /"empty".*list could not be checked.*request failed/],
  ]) {
    test(`${title} in the lookup is an error`, async () => {
      const { dir } = await setup(
        { empty: [] },
        { respond: (name, params, path) => (path === "/datasources" ? respond() : null) }
      );

      assertFailure(dir, await runCli(dir), stderr);
    });
  }

  test("a list that ends before its total is an error", async () => {
    const { dir } = await setup(
      { empty: [] },
      {
        list: names(5),
        respond: (name, params, path) => (path === "/datasources" ? { headers: { total: 9 } } : null),
      }
    );

    assertFailure(dir, await runCli(dir), /"empty".*list could not be checked.*got 5 of 9 datasources/);
  });

  test("a rate-limited lookup is retried", async () => {
    let limited = false;
    const respond = (name, params, path) => {
      if (path !== "/datasources" || limited) return null;
      limited = true;
      return { status: 429, body: "{}", headers: { "retry-after": "0" } };
    };
    const { server, dir } = await setup({ empty: [] }, { respond });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Empty = never;/);
    assert.equal(server.requests.filter(({ path }) => path === "/datasources").length, 2);
  });

  test("lookups share the limit of 4 requests at once", async () => {
    const datasources = Object.fromEntries(names(10, "ds").map((name) => [name, []]));
    const { server, dir } = await setup(datasources, { delay: 50 });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 20);
    assert.equal(server.maxRunning(), 4);
  });
});

describe("type names", { concurrency: true }, () => {
  test("the current conversion is kept", async () => {
    const { dir } = await setup({ "global-translations": ["Hello"], colors: ["red"], "a-b-c": ["x"] });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type GlobalTranslations = 'Hello';/);
    assert.match(output(dir), /export type Colors = 'red';/);
    assert.match(output(dir), /export type ABC = 'x';/);
  });

  test("typeName sets the name", async () => {
    const { dir } = await setup({ "global-translations": ["Hello"] }, {}, [
      { name: "global-translations", typeName: "Translations" },
    ]);

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.match(output(dir), /export type Translations = 'Hello';/);
    assert.doesNotMatch(output(dir), /GlobalTranslations/);
  });

  for (const [name, typeName] of [
    ["2fa-codes", undefined],
    ["my.colors", undefined],
    ["my colors", undefined],
    ["colors", "not-valid"],
    ["colors", ""],
  ]) {
    test(`the invalid name "${typeName ?? name}" is rejected before any request`, async () => {
      const { server, dir } = await setup({ [name]: ["red"] }, {}, [{ name, typeName }]);

      const result = await runCli(dir);

      assertFailure(dir, result, new RegExp(`Datasource "${name}".*not a valid TypeScript type name.*typeName`));
      assert.equal(server.requests.length, 0);
    });
  }

  for (const [name, typeName] of [
    ["colors", "string"],
    ["colors", "any"],
    ["colors", "as"],
    ["colors", "class"],
    ["colors", "never"],
    ["colors", "undefined"],
    ["colors", "interface"],
    ["colors", "default"],
    ["colors", "keyof"],
    ["colors", "readonly"],
    ["colors", "unique"],
    ["colors", "infer"],
  ]) {
    test(`the reserved word "${typeName}" is rejected`, async () => {
      const { server, dir } = await setup({ [name]: ["red"] }, {}, [{ name, typeName }]);

      const result = await runCli(dir);

      assertFailure(dir, result, new RegExp(`Datasource "${name}".*"${typeName}" is a reserved word.*typeName`));
      assert.equal(server.requests.length, 0);
    });
  }

  test("asserts is a valid type name", async () => {
    const { dir } = await setup({ colors: ["red"] }, {}, [{ name: "colors", typeName: "asserts" }]);

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    await assertCompiles(dir, ["asserts"], ['export const a: asserts = "red";']);
  });

  test("a typeName that is not a string is rejected", async () => {
    const { dir } = await setup({ colors: ["red"] }, {}, [{ name: "colors", typeName: 5 }]);

    assertFailure(dir, await runCli(dir), /Datasource "colors".*`typeName` must be a string/);
  });

  test("names that clash in one file are rejected, naming both datasources", async () => {
    const { dir } = await setup({ colors: ["red"], Colors: ["blue"] });

    assertFailure(
      dir,
      await runCli(dir),
      /Datasources "colors" and "Colors" both generate the type "Colors" in \.\/types\/sb-types\.ts.*typeName/
    );
  });

  test("typeName fixes a clash", async () => {
    const { dir } = await setup({ colors: ["red"], Colors: ["blue"] }, {}, [
      { name: "colors" },
      { name: "Colors", typeName: "ColorsUpper" },
    ]);

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    await assertCompiles(dir, ["Colors", "ColorsUpper"], [
      'export const a: Colors = "red";',
      'export const b: ColorsUpper = "blue";',
    ]);
  });

  test("the same name in different files is no clash", async () => {
    const { dir } = await setup({ colors: ["red"], Colors: ["blue"] }, {}, [
      { name: "colors" },
      { name: "Colors", outputFile: "other.ts" },
    ]);

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.match(fs.readFileSync(path.join(dir, "types/other.ts"), "utf8"), /export type Colors = 'blue';/);
  });
});

describe("config type", () => {
  test("importing only the ConfigOptions type compiles, with typeName", async () => {
    const dir = createProject({
      "config.ts": [
        `import type { ConfigOptions } from ${JSON.stringify(CLI)};`,
        "export const config: ConfigOptions = {",
        '  api: { endpoint: "https://api.storyblok.com/v2/cdn", token: "t" },',
        '  datasources: [{ name: "colors", typeName: "Palette" }],',
        "};",
        "export const bad: ConfigOptions = {",
        '  api: { endpoint: "e", token: "t" },',
        "  // @ts-expect-error typeName is a string",
        '  datasources: [{ name: "colors", typeName: 1 }],',
        "};",
      ].join("\n"),
    });

    const compiled = await typeCheck(dir, ["config.ts"]);

    assert.equal(compiled.code, 0, compiled.output);
  });
});
