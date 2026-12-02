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
 * `respond(datasourceName)` may return `{ status, body }` to replace the normal answer.
 */
export const startFakeStoryblok = async (datasources, { respond } = {}) => {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) });

    const custom = respond?.(url.searchParams.get("datasource"));
    if (custom?.dropAfterHeaders) {
      // Promise more bytes than are sent, then cut the connection.
      res.writeHead(200, { "content-type": "application/json", "content-length": 1000 });
      res.write('{"datasource_entries":');
      return setTimeout(() => res.socket.destroy(), 50);
    }

    if (custom) {
      res.writeHead(custom.status, { "content-type": "application/json" });
      return res.end(custom.body);
    }

    const entries = datasources[url.searchParams.get("datasource")];
    if (url.pathname !== "/datasource_entries" || !entries) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "not found" }));
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        datasource_entries: entries.map((name, i) => ({
          id: i + 1,
          name,
          value: name.toLowerCase(),
          dimension_value: null,
        })),
      })
    );
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    endpoint: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const projects = [];

/** Removes every temporary project folder made by `createProject`. */
export const removeProjects = () => {
  for (const dir of projects.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
};

/** Creates a temporary project folder holding the given files. */
export const createProject = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-types-test-"));
  projects.push(dir);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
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
