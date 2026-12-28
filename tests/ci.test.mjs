import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

test("CI runs the workspace and security gates on pull requests", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );

  assert.match(workflow, / {2}pull_request:\n/);
  assert.match(workflow, / {2}push:\n {4}branches:\n {6}- main\n/);
  assert.match(workflow, / {2}contents: read\n/);
  assert.match(workflow, / {2}cancel-in-progress: true\n/);
  assert.match(workflow, / {10}cache: pnpm\n/);
  assert.match(workflow, / {8}image: postgres:17\n/);
  assert.match(workflow, / {6}TEST_DATABASE_URL: postgresql:\/\//);
  for (const job of ["quality", "codeql"]) {
    assert.match(
      workflow,
      new RegExp(
        `^  ${job}:\\n(?:(?!^  [a-z_]+:\\n)[\\s\\S])*?    steps:\\n      - uses: actions/checkout@[^\\n]+\\n        env:\\n          GIT_DEFAULT_HASH: sha256\\n`,
        "m",
      ),
    );
  }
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
  assert.match(
    workflow,
    /- run: corepack pnpm build\n      - run: corepack pnpm audit --audit-level high\n      - uses: actions\/upload-artifact@[a-f0-9]{40}[^\n]*\n        with:\n          name: web-preview-\$\{\{ github\.sha \}\}\n          path: apps\/web\/dist\/\n          if-no-files-found: error\n          retention-days: 7\n/,
  );
  assert.doesNotMatch(workflow, /id-token: write|configure-aws-credentials/);
  assert.doesNotMatch(workflow, /pull_request_target|terraform apply/);
  for (const action of workflow.matchAll(/- uses: ([^\s]+)/g)) {
    assert.match(action[1], /@[a-f0-9]{40}$/);
  }
});
