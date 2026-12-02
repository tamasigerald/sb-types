import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { TSC, configFile, createProject, removeProjects, startFakeStoryblok } from "./helpers.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// `npm publish --dry-run` runs `prepublishOnly`, so these tests see `npm_config_dry_run=true`. Passed on
// to `npm pack`, it writes no tarball. The npm calls below must always do their real work.
const { npm_config_dry_run: _dryRun, ...env } = process.env;

const run = (command, args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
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

    // A clean project outside the repo: the tarball is installed like a consumer would, so npm
    // fetches the dependencies the package lists and nothing else. A removed package would fail to load.
    installed = path.join(work, "project");
    fs.mkdirSync(installed);
    fs.writeFileSync(path.join(installed, "package.json"), JSON.stringify({ name: "clean-project", private: true }));
    await run(
      "npm",
      ["install", "--ignore-scripts", "--no-audit", "--no-fund", path.join(work, packed.filename)],
      installed
    );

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

  test("installs only the dependencies the package lists", () => {
    const modules = path.join(installed, "node_modules");
    const manifest = JSON.parse(fs.readFileSync(path.join(modules, "sb-types", "package.json"), "utf8"));
    const names = fs.readdirSync(modules).filter((name) => !name.startsWith("."));

    assert.deepEqual(names.sort(), ["sb-types", ...Object.keys(manifest.dependencies)].sort());
    assert.ok(fs.existsSync(path.join(modules, ".bin", "sb-types")));
    for (const removed of ["clear", "figlet", "mkdirp", "chalk", "dotenv"]) {
      assert.ok(!names.includes(removed), `${removed} was installed`);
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
    // The command the way `npx sb-types` runs it: the link npm made in `.bin`, which needs the
    // shebang line of the built file.
    const bin = path.join(installed, "node_modules", ".bin", "sb-types");

    const result = await new Promise((resolve) => {
      execFile(
        bin,
        [],
        { cwd: dir, env: { PATH: process.env.PATH } },
        (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
      );
    });

    assert.equal(result.code, 0, result.stderr);
    assert.match(fs.readFileSync(path.join(dir, "types/sb-types.ts"), "utf8"), /export type Colors = ?\s*'blue' \| 'red';/);
  });

  // `module: node16` and `module: node18` are left out on purpose: they reject a type import of this
  // ES module from a CommonJS file (TS1541), which the README states.
  for (const [name, flags] of [
    ["moduleResolution bundler", ["--module", "esnext", "--moduleResolution", "bundler"]],
    ["module nodenext", ["--module", "nodenext"]],
  ]) {
    test(`exports the ConfigOptions type with ${name}`, async () => {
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
          [TSC, "--noEmit", "--strict", "--target", "esnext", ...flags, "config.ts"],
          { cwd: installed },
          (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, output: stdout + stderr })
        );
      });

      assert.equal(output.code, 0, output.output);
    });
  }
});
