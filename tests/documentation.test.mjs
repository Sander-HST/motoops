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

test("AWS decision record captures the proposed architecture and approval gates", async () => {
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  const adr = readme.split(
    "### ADR 006: AWS hosting, region, cost and operations",
  )[1];

  assert.ok(adr, "ADR 006 is present");
  for (const requirement of [
    "Proposed; explicit owner approval is required before provisioning",
    "eu-west-1",
    "ECS Fargate",
    "Application Load Balancer",
    "RDS for PostgreSQL",
    "0.25-vCPU, 1-GiB task",
    "Single-AZ `db.t4g.micro` PostgreSQL 17 database",
    "20 GiB of gp3 storage",
    "Keep the database private",
    "€55–€90 per month",
    "€19.42/month",
    "75% actual spend",
    "90% forecast spend",
    "AWS App Runner",
    "AWS Lambda with API Gateway HTTP API",
    "Aurora Serverless v2",
    "AWS Free Tier",
    "AWS Budget",
    "CloudWatch",
    "30-day retention",
    "automated backups",
    "seven-day retention",
    "test a restore at least quarterly",
    "RPO ≤24 hours",
    "RTO ≤8 hours",
    "maximum of two tasks",
    "Before creating any AWS resource",
    "do not provision resources",
    "terraform apply",
  ]) {
    assert.ok(adr.includes(requirement), requirement);
  }
});
