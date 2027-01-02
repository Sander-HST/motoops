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
    "Hosting baseline accepted by the owner on 2027-01-02",
    "Plan-only Terraform implementation is approved",
    "The accepted plan-only baseline is not that approval",
    "€5–€10/month",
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

test("deployment contract identifies B02a and blocks premature deployment", async () => {
  const adr = await readFile(
    new URL("../docs/aws-hosting.md", import.meta.url),
    "utf8",
  );
  for (const requirement of [
    "I02 remains plan-only",
    "B02a owns the Lambda bootstrap",
    "nodejs24.x",
    "lambda.handler",
    "payload format version 2.0",
    "Authorization Code with PKCE",
    "torquetend/access",
    "token_use=access",
    "verified issuer and subject",
    "without a TCP fallback",
    "terraform init -backend=false",
    "this repository cannot meaningfully run Terraform validation or a PR plan",
    "Authenticated deployment and smoke tests are currently blocked",
    "Never blindly retry",
    "No live provisioning",
  ]) {
    assert.ok(adr.includes(requirement), requirement);
  }
});

test("AI decision preserves bounded asynchronous research and authorization", async () => {
  const [architecture, hosting] = await Promise.all([
    readFile(new URL("../docs/architecture.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/aws-hosting.md", import.meta.url), "utf8"),
  ]);
  assert.match(
    architecture,
    /^### ADR 008: Asynchronous, optional AI assistant and supplier research$/m,
  );
  assert.match(
    hosting,
    /\]\(architecture\.md#adr-008-asynchronous-optional-ai-assistant-and-supplier-research\)/,
  );
  for (const requirement of [
    "No live provider calls, spending",
    "gpt-5.4-mini",
    "SQS/DLQ",
    "explicit confirmation",
    "6,000 input tokens",
    "1,000 output tokens",
    "$5/month",
    "30 days",
    "web_search tool",
    "domain filters",
    "deterministically in application code",
    "basket optimization remains V2",
  ]) {
    assert.ok(architecture.includes(requirement), requirement);
  }
});
