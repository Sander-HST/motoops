import { readFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";

test("CI runs the workspace and security gates on pull requests", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );

  assert.match(workflow, /  pull_request:\n/);
  assert.match(workflow, /  push:\n    branches:\n      - main\n/);
  assert.match(workflow, /  contents: read\n/);
  assert.match(workflow, /  cancel-in-progress: true\n/);
  assert.match(workflow, /          cache: pnpm\n/);
  for (const command of [
    "install --frozen-lockfile",
    "lint",
    "format:check",
    "typecheck",
    "test",
    "build",
    "audit --audit-level high",
  ]) {
    assert.ok(workflow.includes(`- run: corepack pnpm ${command}\n`), command);
  }
  assert.match(workflow, /github\/codeql-action\/init@[a-f0-9]{40}/);
  assert.match(workflow, /github\/codeql-action\/analyze@[a-f0-9]{40}/);
  assert.doesNotMatch(workflow, /pull_request_target|terraform apply/);
  for (const action of workflow.matchAll(/- uses: ([^\s]+)/g)) {
    assert.match(action[1], /@[a-f0-9]{40}$/);
  }
});
