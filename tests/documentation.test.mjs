import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

test("architecture and agent guidance link to each other", async () => {
  const [readme, agents] = await Promise.all([
    readFile(new URL("../README.md", import.meta.url), "utf8"),
    readFile(new URL("../AGENTS.md", import.meta.url), "utf8"),
  ]);

  assert.match(readme, /\]\(AGENTS\.md\)/);
  assert.match(agents, /\]\(README\.md#architecture\)/);
  assert.match(readme, /^## Architecture$/m);
  assert.match(readme, /^## Architecture decision records$/m);
});
