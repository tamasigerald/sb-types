import { execFile } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CLI = path.join(root, "dist", "index.js");
export const TSC = path.join(root, "node_modules", "typescript", "bin", "tsc");

/**
 * Starts a fake Storyblok CDN. `datasources` maps a datasource name to entry names.
 * It also answers `/datasources`, the space's datasource list (every key of `datasources`, or the
 * `list` option: names, in order). With `unknownIsEmpty`, an unknown datasource has no entries
 * instead of a 404.
 * `respond(datasourceName, params, path)` may return `{ status, body, headers }` to replace the normal
 * answer, `{ headers }` to add to it (a `null` header is left out), or `{ dropAfterHeaders: true }`
 * to cut the connection.
 * `delay` is how long each answer takes, in milliseconds. A normal answer sends its headers first,
 * and its body takes as long again.
 */
export const startFakeStoryblok = async (datasources, { respond, delay = 0, list, unknownIsEmpty = false } = {}) => {
  const requests = [];
  let running = 0;
  let maxRunning = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const params = Object.fromEntries(url.searchParams);
    requests.push({ path: url.pathname, params, time: Date.now() });

    running++;
    maxRunning = Math.max(maxRunning, running);
    const wait = () => delay && new Promise((resolve) => setTimeout(resolve, delay));
    /** Sends the last part of an answer. The request no longer counts as running. */
    const finish = (body) => {
      running--;
      res.end(body);
    };
    await wait();

    const custom = respond?.(url.searchParams.get("datasource"), params, url.pathname);
    if (custom?.dropAfterHeaders) {
      running--;
      // Promise more bytes than are sent, then cut the connection.
      res.writeHead(200, { "content-type": "application/json", "content-length": 1000 });
      res.write('{"datasource_entries":');
      return setTimeout(() => res.socket.destroy(), 50);
    }

    if (custom?.status) {
      res.writeHead(custom.status, { "content-type": "application/json", ...custom.headers });
      return finish(custom.body);
    }

    if (url.pathname === "/datasources") {
      const names = list ?? Object.keys(datasources);
      const perPage = Math.min(Number(params.per_page ?? 25), 1000);
      const start = (Number(params.page ?? 1) - 1) * perPage;
      const headers = { total: names.length, "per-page": perPage, ...custom?.headers };
      res.writeHead(200, {
        "content-type": "application/json",
        ...Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== null)),
      });
      return finish(
        JSON.stringify({
          datasources: names.slice(start, start + perPage).map((name, i) => ({
            id: start + i + 1,
            name: `Display ${name}`,
            slug: name,
            dimensions: [],
          })),
          cv: 1,
        })
      );
    }

    const entries = datasources[url.searchParams.get("datasource")] ?? (unknownIsEmpty ? [] : undefined);
    if (url.pathname !== "/datasource_entries" || !entries) {
      res.writeHead(404, { "content-type": "application/json" });
      return finish(JSON.stringify({ error: "not found" }));
    }

    // As in the real API: 25 entries per page by default, 1000 at most.
    const perPage = Math.min(Number(params.per_page ?? 25), 1000);
    const start = (Number(params.page ?? 1) - 1) * perPage;
    const headers = { total: entries.length, "per-page": perPage, ...custom?.headers };

    res.writeHead(200, {
      "content-type": "application/json",
      ...Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== null)),
    });
    res.flushHeaders();
    await wait();
    finish(
      JSON.stringify({
        datasource_entries: entries.slice(start, start + perPage).map((name, i) => ({
          id: start + i + 1,
          name,
          value: name.toLowerCase(),
          dimension_value: `dimension-${name}`,
        })),
      })
    );
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    endpoint: `http://127.0.0.1:${port}`,
    requests,
    /** The highest number of requests that ran at the same time. */
    maxRunning: () => maxRunning,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const projects = [];

/** Removes every temporary project folder made by `createProject`. */
export const removeProjects = () => {
  for (const dir of projects.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
};

/** Installed formatter packages, as folders of node_modules, that a test project can link. */
const FORMATTER_PACKAGES = ["prettier", "@biomejs"];

/**
 * Creates a temporary project folder holding the given files. Like a consumer project, it has
 * the formatters installed (linked from this repo's node_modules); `install` picks which.
 */
export const createProject = (files, { install = FORMATTER_PACKAGES } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-types-test-"));
  projects.push(dir);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  for (const name of install) {
    fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
    fs.symlinkSync(path.join(root, "node_modules", name), path.join(dir, "node_modules", name));
  }
  return dir;
};

export const configFile = ({ endpoint, token, datasources }) =>
  `module.exports = ${JSON.stringify({
    api: { endpoint, token },
    datasources,
    outputPath: "./types/sb-types.ts",
  })};\n`;

/** Runs the built command as a separate process. Never rejects on a non-zero exit. */
export const runCli = (cwd, args = [], env = {}) =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      { cwd, env: { PATH: process.env.PATH, ...env } },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
    );
  });

/** Compiles the project's TypeScript files with the repo's compiler. */
export const typeCheck = (cwd, files) =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      [TSC, "--noEmit", "--strict", "--target", "esnext", ...files],
      { cwd },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code ?? 1) : 0, output: stdout + stderr })
    );
  });
