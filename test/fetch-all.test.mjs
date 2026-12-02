import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";

import {
  configFile,
  createProject,
  removeProjects,
  runCli,
  startFakeStoryblok,
} from "./helpers.mjs";

const TOKEN = "secret-token-123";
const OLD = "// OLD CONTENT\n";

const servers = [];

// Tests run at the same time, as some of them wait: clean up once, at the end.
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

/** The string literals of a generated file, in order. */
const literals = (dir) => [...output(dir).matchAll(/'([^']*)'/g)].map(([, text]) => text);

const assertFailure = (dir, result, stderr) => {
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stderr, stderr);
  assert.equal(output(dir), OLD, "existing output is unchanged");
  assert.ok(!(result.stdout + result.stderr).includes(TOKEN), "token is not shown");
};

describe("paging", { concurrency: true }, () => {
  test("every page is fetched, 1000 entries at a time, with one cv", async () => {
    const entries = names(2001);
    const { server, dir } = await setup({ colors: entries });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(literals(dir), entries.toSorted());
    assert.deepEqual(
      server.requests.map(({ params }) => [params.per_page, params.page]),
      [["1000", "1"], ["1000", "2"], ["1000", "3"]]
    );
    assert.ok(server.requests[0].params.cv);
    assert.equal(new Set(server.requests.map(({ params }) => params.cv)).size, 1);
  });

  test("a page that is exactly full needs no further request", async () => {
    const { server, dir } = await setup({ colors: names(1000) });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(literals(dir).length, 1000);
    assert.equal(server.requests.length, 1);
  });

  test("amount is accepted and ignored", async () => {
    const { server, dir } = await setup({ colors: names(1001) }, {}, [{ name: "colors", amount: 2 }]);

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(literals(dir).length, 1001);
    assert.ok(server.requests.every(({ params }) => params.per_page === "1000"));
  });

  for (const total of [null, "", "many", "-1", "1.5", "1e3"]) {
    test(`a ${total === null ? "missing" : `"${total}"`} total header is an error`, async () => {
      const { dir } = await setup({ colors: ["red"] }, { respond: () => ({ headers: { total } }) });

      assertFailure(dir, await runCli(dir), /"colors".*missing or invalid `total` header/);
    });
  }

  test("a later page without a total header is an error", async () => {
    const { dir } = await setup(
      { colors: names(1001) },
      { respond: (_, { page }) => (page === "2" ? { headers: { total: null } } : null) }
    );

    assertFailure(dir, await runCli(dir), /"colors".*missing or invalid `total` header/);
  });

  test("a total that changes between pages is an error", async () => {
    const { dir } = await setup(
      { colors: names(1001) },
      { respond: (_, { page }) => (page === "2" ? { headers: { total: 1002 } } : null) }
    );

    assertFailure(dir, await runCli(dir), /"colors".*changed from 1001 to 1002/);
  });

  test("fewer entries than the total is an error", async () => {
    const { dir } = await setup({ colors: ["red"] }, { respond: () => ({ headers: { total: 2 } }) });

    assertFailure(dir, await runCli(dir), /"colors".*expected 2 of 2 entries after page 1, but got 1/);
  });
});

describe("request limit", () => {
  test("at most 4 requests run at once across all datasources", async () => {
    const datasources = Object.fromEntries(names(10, "ds").map((name) => [name, names(1001)]));
    const { server, dir } = await setup(datasources, { delay: 100 });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 20);
    assert.equal(server.maxRunning(), 4);
  });

  test("retries of rate-limited requests count towards the limit", async () => {
    const datasources = Object.fromEntries(names(10, "ds").map((name) => [name, ["red"]]));
    const limited = new Set();
    const respond = (name) => {
      if (limited.has(name)) return null;
      limited.add(name);
      return { status: 429, body: "{}", headers: { "retry-after": "0" } };
    };
    const { server, dir } = await setup(datasources, { delay: 100, respond });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 20);
    assert.equal(server.maxRunning(), 4);
  });
});

describe("rate limits", { concurrency: true }, () => {
  /** Answers 429 to the first `times` requests. */
  const rateLimited = (times, headers) => {
    let left = times;
    return { respond: () => (left-- > 0 ? { status: 429, body: "{}", headers } : null) };
  };

  /** The time between each request and the next, in milliseconds. */
  const gaps = ({ requests }) => requests.slice(1).map(({ time }, i) => time - requests[i].time);

  test("429 followed by success writes the types and follows Retry-After", async () => {
    const { server, dir } = await setup({ colors: ["red"] }, rateLimited(1, { "retry-after": "2" }));

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(literals(dir), ["red"]);
    const [gap] = gaps(server);
    assert.ok(gap >= 1900 && gap < 5000, `waited ${gap} ms`);
    assert.equal(new Set(server.requests.map(({ params }) => params.cv)).size, 1);
  });

  test("Retry-After can be a date", async () => {
    // A date has no milliseconds. 6 seconds ahead is longer than the wait without the header.
    const date = new Date(Date.now() + 6000).toUTCString();
    const { server, dir } = await setup({ colors: ["red"] }, rateLimited(1, { "retry-after": date }));

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    const late = server.requests[1].time - Date.parse(date);
    assert.ok(late > -100 && late < 3000, `retried ${late} ms after the date`);
  });

  test("a wait is at most 10 seconds", async () => {
    const { server, dir } = await setup({ colors: ["red"] }, rateLimited(1, { "retry-after": "3600" }));

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    const [gap] = gaps(server);
    assert.ok(gap >= 9900 && gap < 14000, `waited ${gap} ms`);
  });

  test("without Retry-After each wait is longer, and 3 retries can succeed", async () => {
    const { server, dir } = await setup({ colors: ["red"] }, rateLimited(3));

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 4);
    const [first, second, third] = gaps(server);
    assert.ok(first > 500 && second > first && third > second, `waited ${gaps(server)} ms`);
  });

  test("a 429 that repeats fails after 3 retries", async () => {
    const { server, dir } = await setup({ colors: ["red"] }, rateLimited(Infinity, { "retry-after": "0" }));

    assertFailure(dir, await runCli(dir), /"colors".*HTTP 429.*3 retries/);
    assert.equal(server.requests.length, 4);
  });

  test("a later page is retried too", async () => {
    let limited = false;
    const respond = (_, { page }) => {
      if (page !== "2" || limited) return null;
      limited = true;
      return { status: 429, body: "{}", headers: { "retry-after": "0" } };
    };
    const { server, dir } = await setup({ colors: names(1001) }, { respond });

    const result = await runCli(dir);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(literals(dir).length, 1001);
    assert.deepEqual(server.requests.map(({ params }) => params.page), ["1", "2", "2"]);
  });

  for (const status of [401, 404, 500, 503]) {
    test(`HTTP ${status} is not retried, even with Retry-After`, async () => {
      const { server, dir } = await setup(
        { colors: ["red"] },
        { respond: () => ({ status, body: "{}", headers: { "retry-after": "0" } }) }
      );

      assertFailure(dir, await runCli(dir), new RegExp(`"colors".*HTTP ${status}`));
      assert.equal(server.requests.length, 1);
    });
  }

  test("a dropped connection is not retried", async () => {
    const { server, dir } = await setup({ colors: ["red"] }, { respond: () => ({ dropAfterHeaders: true }) });

    assertFailure(dir, await runCli(dir), /"colors": request failed/);
    assert.equal(server.requests.length, 1);
  });
});
