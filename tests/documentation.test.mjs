import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

test("architecture and agent guidance link to each other", async () => {
  const [readme, agents, architecture] = await Promise.all([
    readFile(new URL("../README.md", import.meta.url), "utf8"),
    readFile(new URL("../AGENTS.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/architecture.md", import.meta.url), "utf8"),
  ]);

  assert.match(readme, /\]\(AGENTS\.md\)/);
  assert.match(agents, /\]\(docs\/architecture\.md\)/);
  assert.match(readme, /\]\(docs\/architecture\.md\)/);
  assert.match(architecture, /\]\(\.\.\/AGENTS\.md\)/);
  assert.match(architecture, /\]\(aws-hosting\.md\)/);
  assert.match(readme, /^## Architecture$/m);
  assert.match(readme, /^## Architecture decision records$/m);
});

test("AWS decision record captures the selected database and approval gates", async () => {
  const adr = await readFile(
    new URL("../docs/aws-hosting.md", import.meta.url),
    "utf8",
  );

  assert.match(adr, /^# ADR 006: AWS hosting, region, cost and operations$/m);
  assert.match(adr, /\]\(aurora-validation\.md\)/);
  for (const requirement of [
    "Database selection accepted by the owner on 2026-12-28",
    "Explicit owner approval is required before provisioning",
    "remaining hosting",
    "eu-west-1",
    "Lambda",
    "API Gateway HTTP API",
    "S3",
    "CloudFront",
    "Cognito",
    "Aurora PostgreSQL Serverless v2",
    "0 ACU",
    "Data API",
    "Secrets Manager",
    "Single-AZ",
    "SQS",
    "dead-letter queue",
    "30 seconds",
    "idempotency",
    "100 monthly active users",
    "ACU-hours",
    "AWS Pricing Calculator",
    "75% actual spend",
    "90% forecast spend",
    "AWS Budget",
    "CloudWatch",
    "30-day retention",
    "automated backups",
    "seven-day retention",
    "test a restore at least quarterly",
    "RPO ≤24 hours",
    "RTO ≤8 hours",
    "B02",
    "I02",
    "I03",
    "A01",
    "Before creating any AWS resource",
    "do not provision resources",
    "terraform apply",
  ]) {
    assert.ok(adr.includes(requirement), requirement);
  }
});
