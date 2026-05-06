// Test runner — invokes each test file in sequence so `npm test` runs the full suite.
// Each test file is a standalone tsx-runnable script with its own pass/fail counters and
// `process.exit(failed > 0 ? 1 : 0)` at the end. run-all spawns child processes so file-level
// failures don't poison subsequent runs.
//
// Implementation note: `tsx` ships a CLI entrypoint at `tsx/cli.mjs`. On Windows, the
// `tsx.cmd` shim is hostile to paths containing spaces (cmd.exe argument parsing eats the
// path). We bypass the shim entirely by spawning Node with `--import tsx` and the test
// file as the script argument. Works identically on POSIX.

import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const testFiles = [
  'test-laws.ts',
  'test-prompt-stack.ts',
  'test-installer.ts',
  'test-discernment-gate.ts',
];

let allPassed = true;

for (const file of testFiles) {
  const filePath = resolve(__dirname, file);
  if (!existsSync(filePath)) {
    console.log(`\n━━━ Skipping ${file} (not found) ━━━`);
    continue;
  }
  console.log(`\n━━━ Running ${file} ━━━`);
  // process.execPath has no spaces (Node's install dir); --import tsx registers the TS loader;
  // filePath is passed as a regular argv entry so spaces inside it are preserved.
  const result = spawnSync(process.execPath, ['--import', 'tsx', filePath], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    allPassed = false;
    console.log(`\n!!! ${file} failed (exit ${result.status})`);
  }
}

console.log(allPassed ? '\n✓ All test files passed' : '\n✗ One or more test files failed');
process.exit(allPassed ? 0 : 1);
