# TorqueTend

**The intelligent workshop for motorcycle owners.**

TorqueTend helps private riders manage multiple motorcycles, maintenance schedules, repairs, modifications, parts, preferred suppliers and workshop sessions. Expedition readiness and an optional AI assistant extend the core workflows. Supplier portals, professional workshops, advertising and marketplaces are outside the initial scope.

## Technology

- React, TypeScript, Vite, TanStack Router, Tailwind CSS and shadcn-style components.
- NestJS with code-first GraphQL.
- PostgreSQL and Drizzle ORM; local PostgreSQL 17 and AWS Aurora PostgreSQL Serverless v2 form the accepted database direction.
- Shared application services for the web API, optional AI assistant and future MCP interface.
- pnpm monorepo, Docker Compose, GitHub Actions and planned Terraform-managed AWS infrastructure.

## Local development

Use Node.js 24.22.1 (see `.nvmrc`), Corepack and Docker for local PostgreSQL. No AWS credentials or AI provider are required.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @torque-tend/web dev
```

For the API, database migrations, development-only authentication, synthetic fixtures and test database, follow the [local development guide](docs/local-development.md). Never use production credentials or data locally.

### Quality checks

```sh
corepack pnpm lint
corepack pnpm format:check
corepack pnpm typecheck
corepack pnpm test
corepack pnpm test:e2e
corepack pnpm build
```

The web app has protected routes, session lifecycle UX and generated GraphQL operation types. The garage displays the authenticated user's motorcycle list; maintenance remains a placeholder. Browser route protection is a user-experience boundary, not API authorization. Browser authentication supports the configured Cognito Hosted UI authorization-code/PKCE flow and an explicitly local development mock; offline implementation is not evidence of live Cognito or production readiness.

`corepack pnpm test:e2e` runs Chromium browser tests for login, GraphQL rendering, expired sessions and API error UX. Install the browser once with `corepack pnpm exec playwright install chromium`. The suite intercepts synthetic GraphQL responses; API isolation and validation tests run separately.

CI also runs dependency auditing, CodeQL, Playwright and PostgreSQL integration tests. See [CI and local development](docs/local-development.md#continuous-integration).
CI retains a SHA-labelled frontend preview artifact for seven days; it is not a deployable release.

## Architecture

```text
React → GraphQL / NestJS → application services → Drizzle → PostgreSQL
                                  ↑
                         optional AI / future MCP
```

Production database direction: Aurora PostgreSQL Serverless v2 Standard, one private writer, 0–1 ACU, 10-minute idle auto-pause and RDS Data API. Local development keeps PostgreSQL 17 with a TCP connection.

This decision is accepted as an architectural direction. The Lambda runtime and Cognito/Data API integration are exercised offline; exact Aurora version, real service compatibility, authentication, cost assumptions and deployment readiness remain to be validated. AWS provisioning and deployment are not approved by this decision.

## Architecture decision records

- [Application architecture and ADR 001–005](docs/architecture.md)
- [ADR 006 — AWS hosting, database decision and cost model](docs/aws-hosting.md)
- [Deployment integration contract and rollback](docs/aws-hosting.md#deployment-integration-contract)
- [I01b — Aurora compatibility evidence and validation runbook](docs/aurora-validation.md)

## Contributing

Work is organized into small, independently reviewable [GitHub issues](https://github.com/Sander-HST/torque-tend/issues). Read [AGENTS.md](AGENTS.md) before starting; use dedicated branches and pull requests. Never merge, provision AWS resources, run `terraform apply` or deploy without explicit owner approval.
