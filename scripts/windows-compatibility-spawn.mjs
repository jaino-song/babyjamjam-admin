import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Use the installed copy that frontend ESLint resolves through pnpm.
const frontendRequire = createRequire(new URL("../frontend/package.json", import.meta.url));
const eslintRequire = createRequire(frontendRequire.resolve("eslint/package.json"));
const crossSpawn = eslintRequire("cross-spawn");
const directory = mkdtempSync(join(realpathSync(tmpdir()), "bjj cross spawn "));

try {
  const windows = process.platform === "win32";
  const command = join(directory, windows ? "read directory.cmd" : "read directory.sh");
  writeFileSync(command, windows ? "@cd\r\n" : "#!/bin/sh\npwd\n", { mode: 0o700 });
  const result = crossSpawn.sync(command, [], { cwd: directory, encoding: "utf8", timeout: 10_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(realpathSync(result.stdout.trim()), directory);
  console.log(`cross-spawn ${eslintRequire("cross-spawn/package.json").version}: ${process.platform} command succeeded`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
