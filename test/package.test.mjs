import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { TSC, configFile, createProject, removeProjects, startFakeStoryblok } from "./helpers.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const run = (command, args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(new Error(`${command} ${args.join(" ")} failed: ${stderr || error.message}`)) : resolve(stdout)
    );
  });

describe("package", () => {
  let work;
  let packed;
  let installed;
  let server;

  before(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), "sb-types-pack-"));
    // `pack` only builds a tarball: nothing is published, and no scripts run.
    const output = await run(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", work],
      root
    );
    packed = JSON.parse(output)[0];

    // A clean project: the packed package is unpacked into its node_modules, next to nothing but
    // the dependencies the package itself lists. A removed package would fail to load.
    installed = path.join(work, "project");
    const target = path.join(installed, "node_modules", "sb-types");
    fs.mkdirSync(target, { recursive: true });
    await run("tar", ["-xzf", path.join(work, packed.filename), "-C", target, "--strip-components=1"], work);

    const manifest = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      fs.symlinkSync(path.join(root, "node_modules", name), path.join(installed, "node_modules", name));
    }

    server = await startFakeStoryblok({ colors: ["red", "blue"] });
  });

  after(async () => {
    await server?.close();
    removeProjects();
    fs.rmSync(work, { recursive: true, force: true });
  });

  test("contains the built code and nothing else but package metadata", () => {
    const files = packed.files.map((file) => file.path).sort();

    assert.ok(files.includes("package.json"));
    assert.ok(files.includes("README.md"));
    assert.ok(files.includes("dist/index.js"));
    assert.ok(files.includes("dist/index.d.ts"));
    for (const file of files) {
      assert.match(file, /^(dist\/[^/]+\.(js|d\.ts)|package\.json|README\.md|LICENSE.*)$/, `unexpected file: ${file}`);
    }
  });

  test("runs in a clean project without any removed package", async () => {
    const dir = createProject(
      {
        "sb-types.config.cjs": configFile({
          endpoint: server.endpoint,
          token: "secret-token-123",
          datasources: [{ name: "colors" }],
        }),
      },
      { install: [] }
    );
    const bin = path.join(installed, "node_modules", "sb-types", "dist", "index.js");

    const result = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [bin],
        { cwd: dir, env: { PATH: process.env.PATH } },
        (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
      );
    });

    assert.equal(result.code, 0, result.stderr);
    assert.match(fs.readFileSync(path.join(dir, "types/sb-types.ts"), "utf8"), /export type Colors = ?\s*'blue' \| 'red';/);
  });

  test("exports the ConfigOptions type", async () => {
    fs.writeFileSync(
      path.join(installed, "config.ts"),
      [
        'import type { ConfigOptions } from "sb-types";',
        "export const config: ConfigOptions = {",
        '  api: { endpoint: "https://api.storyblok.com/v2/cdn", token: "token" },',
        '  datasources: [{ name: "colors", use: "value" }],',
        "};",
        '// @ts-expect-error `use` only accepts "name" or "value"',
        'export const invalid: ConfigOptions = { api: { endpoint: "", token: "" }, datasources: [{ name: "colors", use: "id" }] };',
        "",
      ].join("\n")
    );

    const output = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [TSC, "--noEmit", "--strict", "--target", "esnext", "--module", "esnext", "--moduleResolution", "bundler", "config.ts"],
        { cwd: installed },
        (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, output: stdout + stderr })
      );
    });

    assert.equal(output.code, 0, output.output);
  });
});
