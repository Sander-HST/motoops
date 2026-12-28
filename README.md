# TorqueTend

**The intelligent workshop for motorcycle owners.**

TorqueTend helps individual riders manage multiple motorcycles, maintenance schedules, repairs, modifications, parts, preferred suppliers, workshop sessions, and eventually expedition readiness. AI is an optional interaction layer, not a dependency for core operations.

## Product scope

The primary user is a private motorcycle owner, including riders who do their own maintenance. Supplier and professional workshop portals, advertising, and a marketplace are **out of scope** for the initial product.

## Proposed technology

- React + TypeScript + Vite, shadcn/ui
- NestJS GraphQL code-first API
- PostgreSQL + Drizzle ORM
- Embedded AI assistant with shared application-service tools; future external MCP interface
- pnpm monorepo, Docker Compose for local development
- AWS infrastructure defined with Terraform and deployed through GitHub Actions

These choices and the [architecture decisions](#architecture-decision-records) below are proposed pending owner approval. Local development must work without AWS credentials and core functionality must work without an AI provider.

## Local development

Use Node.js 24.22.1 (see `.nvmrc`) and Corepack. Corepack selects the pnpm version pinned in `package.json`:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm format:check
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
```

Run `corepack pnpm format` to format files. The API has a database layer but no server or authentication yet.
Start the frontend with `corepack pnpm --filter @torque-tend/web dev`; the command prints the local URL. `corepack pnpm --filter @torque-tend/web preview` serves a previously built frontend. The root test command also runs the frontend component tests.

The web app is a Vite/React shell with TanStack Router, Tailwind CSS and shadcn-style reusable components. Its navigation, loading and error states are independent of the business API. Garage and maintenance pages are placeholders; the shell does not implement authentication or handle user data. `apps/api` and `packages/contracts` remain empty TypeScript skeletons, and `infrastructure` is reserved for future infrastructure code.

For an existing clone, update the remote URL:

```sh
git remote set-url origin https://github.com/Sander-HST/torque-tend.git
```

For the optional local PostgreSQL service, copy `.env.example` to `.env`, set a local-only `POSTGRES_PASSWORD`, and run:

```sh
docker compose up -d
docker compose down
```

PostgreSQL is bound to localhost and its data persists in the `postgres_data` Docker volume. `docker compose down -v` also deletes that data. Changing the password in `.env` does not update an already initialized database volume. Do not commit `.env` or use production credentials locally.

### Database migrations, fixtures, and tests

The following commands use the local Compose database and create a **separate, dedicated test database**. Run `createdb` only once. Never point either URL at production or a database containing real user data; the integration test applies migrations and creates and deletes synthetic records.

```sh
set -a
. ./.env
set +a
export PGPASSWORD="$POSTGRES_PASSWORD"
export DATABASE_URL="postgresql://${POSTGRES_USER}@127.0.0.1:5432/${POSTGRES_DB}"
docker compose exec postgres createdb -U "$POSTGRES_USER" torque_tend_test
export TEST_DATABASE_URL="postgresql://${POSTGRES_USER}@127.0.0.1:5432/torque_tend_test"
corepack pnpm --filter @torque-tend/api db:migrate
NODE_ENV=development corepack pnpm --filter @torque-tend/api db:seed
corepack pnpm test
```

The seed is optional, synthetic, repeatable, and explicitly requires development mode. After changing Drizzle models, run `corepack pnpm --filter @torque-tend/api db:generate` and review and commit the generated migration and metadata. `db:migrate` applies committed migrations; it does not seed. The database integration test applies migrations to `TEST_DATABASE_URL` and is skipped when that variable is absent. CI supplies a disposable PostgreSQL instance so it runs there.

The workspace overrides Drizzle Kit's transitive `@esbuild-kit/core-utils` esbuild version to avoid a known development-server advisory; revisit the override when upstream updates that dependency.

The models include user-owned motorcycles, odometer readings, maintenance templates and events, repairs, suppliers, and parts, with creation and update timestamps. Owner-qualified foreign keys reject cross-user relationships; deleting a referenced template, supplier, or repair requires removing its references first. User deletion cascades to owned data.

`forPrincipal` in `apps/api/src/db/store.ts` is an internal repository boundary: its caller must supply a **verified** `{ userId }` derived from authentication, never from request input. It validates inputs, assigns ownership itself, and scopes every CRUD query; missing records and other users' records have the same result. B02 must establish the verified identity and user provisioning and call shared services that use this boundary. Do not expose the database connection, unscoped SQL, or principal selection to clients; there is no PostgreSQL row-level security or implemented authentication. Database constraints reinforce relationship integrity, but they do not authorize direct SQL access.

### Existing local database after the rename

The previous default database and user were both `motoops`. To retain an existing database, keep its original `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` in `.env` and use the original Compose project name and volume configuration. Compose normally derives the project name from the directory, so renaming the directory can otherwise select a different volume. Stop the old service first, then use `docker compose -p <original-project-name> up -d` (and the same `-p` value for subsequent commands). Inspect `docker volume ls` if needed to identify the original project and its `postgres_data` volume. The new defaults do not rename a database or user in an initialized volume.

To initialize a fresh database instead, use the new `.env.example` values and a local-only password, choose an unused Compose project name, verify that its `postgres_data` volume does not already exist with `docker volume ls`, then run `docker compose -p <unused-project-name> up -d`. Stop any other service using port 5432 first. Keep using that project name for subsequent Compose commands. Neither option deletes or migrates an existing volume.

## Continuous integration

Pull requests and pushes to `main` run the CI workflow with the pinned Node and pnpm versions, a frozen lockfile, and a disposable PostgreSQL service for integration tests. It caches the pnpm store, runs the local checks above, audits all dependencies for high or critical vulnerabilities (`corepack pnpm audit --audit-level high`), and scans JavaScript and TypeScript with CodeQL. Audit and scanning require network access; CodeQL results appear in GitHub code scanning. Actions are pinned to commit SHAs and the workflow does not deploy or require AWS credentials. GitHub branch protection must be configured separately if these checks should be required for merging.

## Project execution

Work is organized into small, independently reviewable GitHub issues. Each issue should specify dependencies, exact scope, acceptance criteria, tests, and explicit exclusions. Agents work on dedicated branches and open PRs; they must never merge, run `terraform apply`, deploy to production, or modify live AWS resources without owner approval.

Start with the foundation and architecture/cost decisions before implementation or provisioning. See GitHub Issues for the execution roadmap.

See [AGENTS.md](AGENTS.md) for contribution, security, and approval rules.

## Architecture

```text
Browser (apps/web) --> GraphQL API (apps/api) --> application services --> Drizzle --> PostgreSQL
                               ^                         ^
                               |                         |
                    authenticated context       optional assistant / future MCP
```

`packages/contracts` is reserved for shared contracts, not server secrets or authorization logic. GraphQL resolvers and any assistant or MCP adapters are entry points to the same application services; they must not implement alternate business rules or access the database around those services. External MCP is future work, not an available endpoint.

Authentication establishes a verified principal at each external entry point. Application services authorize that principal and validate operations regardless of caller. User-owned records and relationships must be scoped to the principal on create, read, update, and delete, including lookups by ID, nested fields, loaders, and tool calls. Ownership comes from the authenticated context, never a client-supplied user ID. Reject unauthorized operations without exposing another user's data. Explicitly public operations such as health checks must be identified separately.

Production authentication, application services, assistant tools, MCP, and deployment are **not implemented**. The internal database repository is principal-scoped but cannot authenticate its caller. Each external entry point and application service must include validation and permission tests at its boundary and isolation tests using at least two users.

## Architecture decision records

These records capture proposed direction, not permission to provision or deploy. The owner must approve or supersede them before they are treated as accepted decisions.

### ADR 001: Code-first GraphQL API

- **Status:** Accepted.
- **Context:** The web client needs a typed API for maintenance workflows.
- **Decision:** Use NestJS with code-first GraphQL. Resolvers translate validated input and authenticated context into application-service calls; domain rules and authorization remain in services. Define explicit public operations and consistent errors without leaking sensitive details.
- **Consequences:** Schema generation, validation, authentication guards, request-scoped context and any loaders must be tested, including cross-user access and nested queries. Neither NestJS nor GraphQL is installed yet.

### ADR 002: PostgreSQL and Drizzle

- **Status:** Accepted.
- **Context:** Durable relational data and reproducible schema changes are needed.
- **Decision:** Use PostgreSQL with Drizzle models and versioned migrations. Repository queries and writes must enforce ownership, including related records; database constraints should reinforce integrity where applicable.
- **Consequences:** Test migrations, constraints and user-scoped CRUD against a test database. Local Compose is optional and separate from production. The internal repository requires a trusted principal; direct database access does not enforce authorization.

### ADR 003: Authentication and authorization boundary

- **Status:** Accepted.
- **Context:** Motorcycle and maintenance data is private to its owner.
- **Decision:** Verify credentials at each external boundary and pass a trusted principal to application services. Enforce authorization and input validation in shared services, not only in the UI or transport. A development-only mock identity must be explicitly configured and impossible to enable in production; an identity provider and session implementation remain to be selected.
- **Consequences:** Unauthenticated and unauthorized requests must fail closed. Test missing or invalid credentials, malformed input, and cross-user access across all entry points. Authentication is not implemented yet; repository isolation depends on its caller providing a verified principal.

### ADR 004: Shared services for assistant and MCP

- **Status:** Accepted.
- **Context:** An optional assistant and a future external MCP interface may offer the same operations as the UI.
- **Decision:** Both use the same validated, authorized application services and principal as other callers. Expose only explicitly selected tools; require authorization for every call and user confirmation for mutations. No anonymous mutating tools. Core maintenance flows must work without AI.
- **Consequences:** Test equivalent permissions, isolation, validation and mutation confirmation for each adapter. MCP transport, authorization and rate limiting require a separate design before exposure; neither adapter exists yet.

### ADR 005: Development and deployment boundaries

- **Status:** Accepted.
- **Context:** Contributors need local development without access to live infrastructure or production data.
- **Decision:** Keep local configuration and data separate from production, using local-only credentials and the optional localhost-bound Compose database. Plan AWS infrastructure with Terraform and deployments through GitHub Actions, subject to separate review of environment isolation, secrets, least privilege, approvals and rollback.
- **Consequences:** No AWS resources, Terraform configuration or deployment workflows are provisioned by this decision. Never merge a PR, modify live AWS resources, run `terraform apply`, or deploy to production without explicit owner approval.

### ADR 006: AWS hosting, region, cost and operations

- **Status:** Proposed; explicit owner approval is required before provisioning.
- **Context:** The product needs an EU-hosted path for its NestJS API and PostgreSQL data, with a known low-traffic starting cost and a safe route to scale. The application and infrastructure are not implemented yet; this proposal depends on the F02 contracts being available.
- **Decision (proposed):**
  - Use Europe (Ireland), `eu-west-1`, as the initial region because it is in the EU and provides the required AWS services. Confirm the users' data-residency needs and service availability before selecting it. Keep application data, logs and backups in-region by default; a region choice alone does not establish regulatory compliance.
  - For the first AWS deployment, run the API as an ECS Fargate service behind an Application Load Balancer (ALB), and use Amazon RDS for PostgreSQL. Start with one Linux/x86 0.25-vCPU, 1-GiB task and a Single-AZ `db.t4g.micro` PostgreSQL 17 database with 20 GiB of gp3 storage. Keep the database private and allow connections only from the API service. Do not add a NAT Gateway unless a demonstrated need justifies its recurring cost.
  - Treat the following as a planning estimate, not a quote: approximately **€55–€90 per month** for a continuously running low-traffic environment (730 hours/month), before tax, material data transfer, optional NAT Gateway, Multi-AZ, cross-region copies or unusual log volume. The estimate assumes one Fargate task at the selected CPU/memory and Linux/x86 settings; one ALB running continuously with minimal capacity-unit usage (base hourly charge about €19.42/month); one on-demand Single-AZ `db.t4g.micro` PostgreSQL 17 instance running continuously; 20 GiB gp3 database storage; and at most 1 GiB of CloudWatch log ingestion/month with 30-day retention. It excludes commitments/discounts and assumes no NAT Gateway. Instance availability, region rates, usage and AWS prices change; reproduce these inputs in the AWS Pricing Calculator for `eu-west-1` before approval.
  - Set an initial non-production monthly AWS Budget of **€100** (or equivalent account billing currency), with notifications at 75% actual spend and 90% forecast spend. Treat notifications as alerts, not a spending cap: billing and notification delays can allow additional charges. Give production its own budget after the owner approves its capacity, availability and recovery requirements.
  - Compare alternatives before implementation:
    - **AWS App Runner** can run the container with managed HTTPS and autoscaling without an ALB, reducing infrastructure operations. Its provisioned container minimum is still billable, and private database connectivity needs a VPC connector; validate its real monthly cost and network path against Fargate before replacing the proposed baseline.
    - **AWS Lambda with API Gateway HTTP API** can reduce idle application compute and scale per request, but the NestJS/GraphQL runtime, cold starts and PostgreSQL connection management add design and test work. A VPC-connected function may need RDS Proxy or another connection strategy. Revisit it if measured idle compute dominates cost.
    - **Aurora Serverless v2** offers a managed PostgreSQL-compatible scaling option, but capacity, storage and I/O charges still apply, and its minimum/auto-pause behavior must be checked for the selected engine version. It is not assumed to be cheaper than a small RDS instance. Self-managed PostgreSQL on containers or EC2 is not selected because it shifts patching, failover and backup duties to the team.
  - Do not assume the AWS Free Tier makes a 24/7 environment free. New-account credits and free offers depend on account eligibility, plan and time window; older accounts can have different terms. Treat any credits as temporary and verify current limits before use.
  - Initially keep one API task and scale it manually after load testing; configure a maximum of two tasks if CPU-based scaling is enabled. The ALB remains a fixed hourly cost while running. Scale the database vertically first; evaluate Multi-AZ only when availability requirements and its additional instance cost are approved.
  - Use CloudWatch metrics and alarms for API 5xx/latency, healthy targets, task CPU/memory, and database CPU, connections and free storage. Keep application logs for 30 days initially and alert on the AWS Budget. Review log ingestion, retention and data transfer costs as usage grows.
  - Enable encrypted RDS automated backups with seven-day retention in non-production and point-in-time recovery. Take a manual snapshot before schema changes and test a restore at least quarterly. Propose a production recovery target of **RPO ≤24 hours** and **RTO ≤8 hours**, with retention and any cross-region backup to be explicitly approved based on the final requirements and cost.
- **Consequences:** The Fargate/ALB/RDS baseline is straightforward for the existing container and PostgreSQL direction but has always-on fixed costs, and one task plus Single-AZ RDS is not highly available. ALB, database, network, backup, logging and data-transfer charges must be reviewed together. AWS Budgets are not hard limits. No infrastructure is provisioned by this ADR.
- **Approval gate:** Before creating any AWS resource or enabling deployment, the owner must explicitly approve the region and residency assumptions, a dated Pricing Calculator estimate, monthly budgets and alerts, availability/scaling limits, backup retention and recovery targets, and security/IAM design. A proposed ADR, issue or PR review is not that approval. Until then, do not provision resources, deploy to production, or run `terraform apply`.
- **Pricing and service references:** [AWS Regions](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html), [ECS/Fargate pricing](https://aws.amazon.com/ecs/pricing/), [ALB pricing](https://aws.amazon.com/elasticloadbalancing/pricing/), [RDS for PostgreSQL pricing](https://aws.amazon.com/rds/postgresql/pricing/), [App Runner pricing](https://aws.amazon.com/apprunner/pricing/), [Lambda pricing](https://aws.amazon.com/lambda/pricing/), [RDS automated backups](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.html), [AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html), and [AWS Free Tier](https://aws.amazon.com/free/).
