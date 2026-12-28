import { test } from "node:test";

test("workspace entry points load", async () => {
  await Promise.all([
    import("../apps/web/src/index.ts"),
    import("../apps/api/src/index.ts"),
    import("../packages/contracts/src/index.ts"),
  ]);
});
