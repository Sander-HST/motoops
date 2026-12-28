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

Run `corepack pnpm format` to format files.
Start the frontend with `corepack pnpm --filter @torque-tend/web dev`; the command prints the local URL. `corepack pnpm --filter @torque-tend/web preview` serves a previously built frontend. The root test command also runs the frontend component tests.

The web app is a Vite/React shell with TanStack Router, Tailwind CSS and shadcn-style reusable components. Its navigation, loading and error states are independent of the business API. Garage and maintenance pages are placeholders; the shell does not implement authentication or handle user data. `packages/contracts` is a TypeScript skeleton, and `infrastructure` is reserved for future infrastructure code.

### Local API

The API listens on `127.0.0.1:3000` (or `PORT`) and requires a migrated local PostgreSQL database for readiness and authenticated queries. From the repository root, set `DATABASE_URL` as in the database section below, then run:

```sh
corepack pnpm --filter @torque-tend/api build
NODE_ENV=development AUTH_MODE=mock corepack pnpm --filter @torque-tend/api start
```

`GET /health` is public liveness; `GET /ready` is public and returns 503 when PostgreSQL is unavailable. `POST /graphql` provides `motorcyclesList`, `motorcycle(id: ID!)`, and `createMotorcycle(input: {name: String!})`. For local use only, send `x-dev-user: rider` (1–64 ASCII letters, digits, underscores or hyphens). The first request provisions a synthetic local user; a different header value represents a different user. **This header is not a credential**: never expose mock mode to untrusted clients or use real data. Mock authentication is enabled only with both settings above, and startup rejects it in any other `NODE_ENV`. Without it, GraphQL operations fail closed; production authentication is not implemented. Do not deploy this API until a real identity provider, verified credentials and deployment-specific network controls are implemented.

GraphQL validation errors use `BAD_USER_INPUT`, missing or invalid authentication uses `UNAUTHENTICATED`, and unexpected errors use `INTERNAL_SERVER_ERROR` without internal details. Health endpoints are explicitly public; other HTTP handlers are denied by default. Generate the current schema to stdout with `corepack pnpm --filter @torque-tend/api schema` after building. Motorcycle lookups use a per-request, principal-bound DataLoader for deduplication; its batch function currently performs scoped individual lookups, not a bulk SQL query. Never share loaders across requests or users.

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

The workspace overrides Drizzle Kit's transitive `@esbuild-kit/core-utils` esbuild version to avoid a known development-server advisory, and Apollo Server's `@graphql-tools/utils` to a patched version; revisit these overrides when upstream updates those dependencies.

The models include user-owned motorcycles, odometer readings, maintenance templates and events, repairs, suppliers, and parts, with creation and update timestamps. Owner-qualified foreign keys reject cross-user relationships; deleting a referenced template, supplier, or repair requires removing its references first. User deletion cascades to owned data.

`forPrincipal` in `apps/api/src/db/store.ts` is an internal repository boundary: its caller must supply a **verified** `{ userId }` derived from authentication, never from request input. It validates inputs, assigns ownership itself, and scopes every CRUD query; missing records and other users' records have the same result. The API provisions development mock users and passes their principal through the motorcycle service; production identity verification is not implemented. Do not expose the database connection, unscoped SQL, or principal selection to clients; there is no PostgreSQL row-level security. Database constraints reinforce relationship integrity, but they do not authorize direct SQL access.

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

Production authentication, assistant tools, MCP, and deployment are **not implemented**. The initial motorcycle application service uses the principal-scoped database repository; the repository itself cannot authenticate its caller. Each external entry point and application service must include validation and permission tests at its boundary and isolation tests using at least two users.

## Architecture decision records

These records capture proposed direction, not permission to provision or deploy. The owner must approve or supersede them before they are treated as accepted decisions.

### ADR 001: Code-first GraphQL API

- **Status:** Accepted.
- **Context:** The web client needs a typed API for maintenance workflows.
- **Decision:** Use NestJS with code-first GraphQL. Resolvers translate validated input and authenticated context into application-service calls; domain rules and authorization remain in services. Define explicit public operations and consistent errors without leaking sensitive details.
- **Consequences:** Schema generation, validation, authentication guards, request-scoped context and any loaders must be tested, including cross-user access and nested queries. The initial API provides motorcycle operations and a request-local loader.

### ADR 002: PostgreSQL and Drizzle

- **Status:** Accepted.
- **Context:** Durable relational data and reproducible schema changes are needed.
- **Decision:** Use PostgreSQL with Drizzle models and versioned migrations. Repository queries and writes must enforce ownership, including related records; database constraints should reinforce integrity where applicable.
- **Consequences:** Test migrations, constraints and user-scoped CRUD against a test database. Local Compose is optional and separate from production. The internal repository requires a trusted principal; direct database access does not enforce authorization.

### ADR 003: Authentication and authorization boundary

- **Status:** Accepted.
- **Context:** Motorcycle and maintenance data is private to its owner.
- **Decision:** Verify credentials at each external boundary and pass a trusted principal to application services. Enforce authorization and input validation in shared services, not only in the UI or transport. A development-only mock identity must be explicitly configured and impossible to enable in production; an identity provider and session implementation remain to be selected.
- **Consequences:** Unauthenticated and unauthorized requests must fail closed. Test missing or invalid credentials, malformed input, and cross-user access across all entry points. Only the explicit development mock is implemented; production identity verification remains outstanding, and repository isolation depends on its caller providing a verified principal.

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
- **Context:** Supersedes the previous proposed Fargate, ALB and RDS baseline, not ADR 001–005. The €5–€10/month personal-use goal is a planning target, not a quote or spending cap. Local work remains independent of AWS and no deployed behavior has been validated.
- **Decision (proposed, subject to the spike and approval below):**
  - Use `eu-west-1` (Ireland); validate residency and the exact engine version before approval. Keep database, secrets, jobs, logs and backups in-region. CloudFront is a global edge service: review cache, access logs and data transfers separately; a region choice alone does not establish compliance.
  - Serve the static React app from private S3 via CloudFront origin access control and HTTPS. Use Cognito for authentication. Browser → API Gateway HTTP API → Lambda hosts NestJS and code-first GraphQL; shared services retain validation, authorization and principal-scoped access under ADR 003/004. Do not cache authenticated GraphQL responses at the CDN. Restrict CORS, token audience/issuer and scopes, IAM, origin access and public routes.
  - Use Aurora PostgreSQL Serverless v2, **Standard**, one writer, minimum **0 ACU**, maximum initially **1 ACU**, and a 10-minute idle auto-pause, with RDS Data API and Secrets Manager. Lambda calls AWS public service endpoints without VPC attachment; Data API accesses the private cluster without exposing a PostgreSQL port. Grant only the required cluster, secret and SQL privileges; encrypt data and limit secret access. No external database service. No Fargate, ALB, NAT Gateway, RDS Proxy or paid VPC endpoints in this baseline without a separately justified and approved decision. One writer is not highly available.
  - The [AWS Data API region/version matrix](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.Aurora_Fea_Regions_DB-eng.Feature.Data_API.html) lists Ireland and Aurora PostgreSQL 16.1+; [auto-pause](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-auto-pause.html) requires 16.3+ in the 16 branch. Thus 16.3 is a feature floor, **not** a promise that this older minor remains orderable or supported. Before provisioning select a currently orderable, standard-support 16.x or newer minor shown by both matrices and the region's `describe-db-engine-versions` and `describe-orderable-db-instance-options`; confirm Data API, 0 ACU, pause interval and the 1 ACU maximum together. Recheck support dates to avoid extended-support charges.
  - **Data and runtime proof required:** Drizzle has an [AWS Data API PostgreSQL driver](https://orm.drizzle.team/docs/connect-aws-data-api-pg) and a Data API migrator; it is not the local TCP PostgreSQL driver. Data API is stateless between calls, not a general persistent session or connection pool: do not rely on session settings, temporary tables, advisory locks across calls, or session-based tenant context. Use parameterized operations and explicit transaction IDs for multi-statement transactions; keep them short and sequential, commit/rollback on every path and handle expiry/ambiguous results. AWS rolls back transactions after three minutes of inactivity; concurrent calls using one transaction ID can fail. The [Data API limits](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.limitations.html) include 1 MiB per response and 64 KB per row, requiring bounded results and pagination. Decimal values, timestamps and array parameters need particular attention. Test migrations separately: Data API normally times out at 45 seconds; `continueAfterTimeout` can leave DDL running, so never blindly retry. Validate the actual Drizzle migration tooling and timeout behavior or use an explicitly approved controlled migration path, never a public database endpoint.
  - Before I02, specify a small, separately approved implementation spike with a disposable environment and synthetic data: compare local Compose PostgreSQL at the chosen major version with Aurora/Data API for generated migrations, rollback, constraints, transactions, ownership isolation and concurrent writes; exercise `numeric`, bigint, timestamps/time zones, JSON, UUID, nulls, arrays and large rows/results against the actual Drizzle versions. Test limits and unsupported mappings, SQL errors, secrets/IAM, paused and warm behavior, and cleanup. Use local tests first; AWS resource creation requires the separate approval below. No deployment, compatibility or timing is proven by this ADR.
  - **Latency and retries:** [HTTP API integration timeout](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html) is 30 seconds; Lambda cold start plus database resume can exceed it. AWS describes typical resumes around 15 seconds, but after more than 24 hours paused resume can take 30 seconds or longer. Data API can return `DatabaseResumingException`. A client timeout does not cancel or prove rollback of a mutation. Return a sanitized retryable unavailable/timeout response when possible, expose a warming/retry state in the UI, and use bounded backoff with jitter for safe reads. Mutations need durable, principal-scoped idempotency keys and transactional deduplication; after an ambiguous timeout poll/reconcile the operation status rather than blindly repeat it. Do not hold an HTTP request open waiting indefinitely or claim exactly-once execution. Consider an asynchronous operation if the spike cannot meet the deadline.
  - **Optional research/AI:** Submit validated requests to SQS, with a durable job record keyed by an unguessable ID and authenticated owner; API reads and cancellation must re-authorize ownership. Use a transactional outbox or equivalent recovery for the database/SQS dual write. A separate Lambda worker uses bounded reserved concurrency, per-user quotas, bounded retries and a dead-letter queue. Size visibility timeout to at least six times the Lambda timeout plus the batching window, and report individual batch failures. Delivery is at least once: make job processing and state transitions idempotent and recover stuck jobs. Never trust a user ID in the message; resolve the recorded principal and authorize again in shared services. Persist minimal inputs/results with retention, avoid secrets or sensitive data in logs and DLQ, and enforce least privilege. Proposed mutations require explicit user approval and reauthorization at execution per ADR 004. Queue/AI failure must not block core maintenance. Future MCP would use the same job and service boundaries, approval and isolation, with its own transport/auth/rate-limit design; this ADR does not implement MCP.
  - **Fallback:** If Data API/Drizzle or latency fails the spike, compare private Single-AZ RDS PostgreSQL `db.t4g.micro` with 20 GiB gp3 and VPC-attached Lambda using bounded connections and concurrency. The function needs private database security-group access and a separately designed route to AWS APIs: a NAT Gateway for Secrets Manager, SQS and other public endpoints, or separately justified paid endpoints / split non-VPC components. Include NAT hourly, data processing and transfer costs, or prove an alternative path before pricing it at zero. No public database, RDS Proxy, endpoint or NAT is implicitly approved.

#### Illustrative monthly cost model

As of **2026-12-28**, use [AWS Pricing Calculator](https://calculator.aws/) with on-demand USD, `eu-west-1`, 730 hours/month and the inputs below; CloudFront uses its applicable Europe price class. This is a **manual sensitivity model**, not a saved calculator result or verified Ireland price list. Approximate unit rates below are deliberately explicit placeholders pending a dated calculator export; replace each with the actual regional rate and recalculate before owner approval. For comparison only, use **USD 1 = EUR 0.92**, not a live FX quote. Excludes VAT/tax, AI/model/search-provider charges, support plans, domains, unusual traffic, extended support and one-off restore/migration charges. Actual prices and eligibility change; do not treat these totals as commitments.

| Calculator input / assumed rate (USD)                                       |                          Idle |                    Personal | 100 monthly active users |
| --------------------------------------------------------------------------- | ----------------------------: | --------------------------: | -----------------------: |
| Aurora Standard compute, $0.14/ACU-hour                                     |           5 ACU-hours = $0.70 |                  35 = $4.90 |             280 = $39.20 |
| Aurora storage, $0.12/GB-month                                              |                  1 GB = $0.12 |                   5 = $0.60 |               20 = $2.40 |
| Aurora I/O, $0.22/million                                                   |                  0.1m = $0.02 |                0.5m = $0.11 |              10m = $2.20 |
| Backup above included database volume, $0.025/GB-month                      |                     0 GB = $0 |                   1 = $0.03 |                5 = $0.13 |
| Data API, $0.35/million request units                                       |                 1,000 = $0.00 |             100,000 = $0.04 |               2m = $0.70 |
| Secrets Manager, $0.40/secret + $0.05/10,000 calls                          | 1 secret, 1,000 calls = $0.41 |           1, 10,000 = $0.45 |       1, 100,000 = $0.90 |
| Lambda, $0.20/million requests + $0.0000167/GB-second                       |       1,000, 250 GB-s = $0.00 | 70,000, 17,500 GB-s = $0.31 | 1m, 250,000 GB-s = $4.38 |
| HTTP API, $1/million requests                                               |                 1,000 = $0.00 |              50,000 = $0.05 |          800,000 = $0.80 |
| SQS, $0.40/million request units, including retries/DLQ                     |                 1,000 = $0.00 |              10,000 = $0.00 |          500,000 = $0.20 |
| Cognito user-pool MAU, assume $0.006/MAU                                    |                     1 = $0.01 |                   1 = $0.01 |              100 = $0.60 |
| CloudWatch, $0.76/GB ingested + $0.03/GB-month stored                       |           0.1 GB each = $0.08 |           1 GB each = $0.79 |       10 GB each = $7.90 |
| S3 static storage/requests, assume $0.03/GB-month and $0.005/1,000 requests |           1 GB, 1,000 = $0.04 |        1 GB, 10,000 = $0.08 |    1 GB, 100,000 = $0.53 |
| CloudFront, assume $0.12/GB outbound + $0.01/10,000 requests                |         0.1 GB, 1,000 = $0.01 |        1 GB, 50,000 = $0.17 |        50 GB, 2m = $8.00 |
| Other networking                                                            |                            $0 |                          $0 |                       $0 |
| **Approximate total, rounded USD / EUR**                                    |             **$1.39 / €1.28** |           **$7.54 / €6.94** |      **$67.94 / €62.50** |

Compute assumptions: idle includes 10 maintenance/resume hours at 0.5 ACU = 5 ACU-hours, not zero. Personal assumes 120 separate 20-minute activity windows/month, each followed by the full 10-minute pause timeout, at 0.5 ACU: 30 ACU-hours, plus 5 for maintenance. For 100 users assume 1,000 such non-overlapping windows = 500 active hours at 0.5 ACU, plus 25 ACU-hours of scaling and 5 for maintenance. These are capacity-time assumptions, not request counts; overlapping activity, health checks, persistent connections, failed pauses, upgrades or background jobs change them. The 100-user request volumes, stored data, egress and logs are illustrative, not forecasts; size Data API request units for payloads and transaction calls, not just GraphQL requests. Lambda durations above include API and workers; include retries in request and compute counts. CloudFront egress includes public response delivery; no VPC, NAT or cross-AZ traffic is assumed for the preferred path. Confirm service-specific data transfer and origin fetches in the calculator.

The table intentionally applies **no free usage or credits**. Persistent monthly allowances, where currently offered and applicable (such as Lambda and SQS request/compute allowances, Cognito MAU and the CloudFront free tier), are distinct from time-limited new-account plans/credits; Data API's documented first-year allowance is temporary, not permanent. Confirm account eligibility, aggregation across services and current terms in [AWS Free Tier](https://aws.amazon.com/free/). Aurora backup allowance is limited to the applicable database volume; the backup row is excess only. Secrets, storage, I/O and active ACUs do not disappear when compute pauses. A never-pausing writer at 0.5 ACU costs 365 × $0.14 = **$51.10/month** compute; at the proposed 1 ACU maximum for all 730 hours it costs **$102.20/month**, before every other charge. These are capacity exposures, not hard total-bill caps. At these assumptions the target is plausible only for light, successfully paused use, not guaranteed.

For comparison, price the fallback with the same non-database usage, excluding Aurora compute/storage/I/O and Data API: Single-AZ RDS `db.t4g.micro` 730 × **$0.017 = $12.41**, 20 GB gp3 × assumed $0.12 = **$2.40**, backup excess as above, and one NAT Gateway 730 × assumed $0.06 = **$43.80** plus 1 GB processing × $0.06 = **$0.06**; add cross-AZ/Internet transfer if applicable. Retain Secrets Manager, Lambda, API, logs and other shared charges. This yields approximately **$59–$85/month** across the above workloads, before further network costs and FX/tax. [RDS price comparison](https://cloud-credits.org/prices/rds/db-t4g-micro/eu-west-1) is indicative; validate all assumptions against AWS regional prices. A design avoiding NAT must explicitly explain and price each required API/egress path. RDS is continuously billed and is not equivalent to paused Aurora.

#### I01b compatibility spike — evidence as of 2026-12-28

**Recommendation: conditional plan-only investigation, not deployment.** ADR 006 remains proposed. The owner must approve the recommendation before I02 plan-only design proceeds; provisioning, deployment and architecture sign-off remain blocked on separate owner approval and the real-cloud and B02 checks below. No AWS resources were created or queried in this spike. No current engine/region combination has been confirmed orderable; documentation eligibility is not orderability. B02 (#5) is merged, but its service and authentication path has not been validated against Data API.

| Case                                  | Evidence                                                                                                                                                             | Result / remaining work                                                                                                                                                                            |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B01 schema and tenant isolation       | `apps/api/test/database.test.mjs`: committed migration twice, two synthetic users, scoped CRUD, constraints and owner-qualified relationships on PostgreSQL          | **Local only**; authentication is outside B01; direct SQL is not authorized by RLS. Re-run through B02 services and both adapters before deployment.                                               |
| Migration fresh, upgrade and recovery | `apps/api/test/postgres-spike.test.mjs`: synthetic migration journal, upgrade, transactional DDL failure, rollback and corrected retry                               | **Pass, local PostgreSQL 17.12**. B01 has only one actual migration; the upgrade is synthetic. Data API migrator, real interrupted DDL and recovery are **unverified**.                            |
| Parameterization and values           | Local test covers exact decimal and bigint strings, UUID, JSON, offset timestamp, null and arrays; mock uses the actual Drizzle Data API driver and a hostile string | **Pass locally / mock only**. Actual Data API encoding, precision, timezone and array round trips are **unverified**; never convert arbitrary bigint/decimal to JavaScript number.                 |
| Transactions and concurrency          | Local two concurrent increments commit, third rolls back; mocked Data API checks transaction IDs, commit and rollback                                                | **Pass locally / mock only**. Actual Data API lock behavior, transaction expiry, overlapping requests and ambiguous commit are **unverified**.                                                     |
| Responses and failures                | Mock checks metadata, null, array response, wrapped error causes, and no driver retry for synthetic resuming, timeout and access-denied errors                       | **Mock only**. SDK retry behavior, service exceptions and limits are **unverified**. Errors can include SQL/parameters; sanitize externally and do not log sensitive data.                         |
| Result bounds                         | Local test checks `LIMIT`; AWS documents 1 MiB response and 64 KB row limits                                                                                         | **Not satisfied for B01 list**: `forPrincipal().list()` is unbounded. Add ownership-scoped keyset pagination and byte/field limits before a Data API deployment; test over-limit responses in AWS. |
| Engine, pause, 1 ACU and latency      | AWS feature documentation only                                                                                                                                       | **Unverified**: actual orderability, support lifecycle, resource limits, pausing, cold Lambda, >24h resume and HTTP API deadline.                                                                  |

Run the isolated tests with a **dedicated disposable** `TEST_DATABASE_URL` using the local setup above: `node --test apps/api/test/data-api-spike.test.mjs apps/api/test/postgres-spike.test.mjs apps/api/test/database.test.mjs`. The first file uses a mock `send` with the actual pinned Drizzle and SDK classes; it never contacts AWS. The others create and delete synthetic data and schemas. They do not execute the cloud procedure. The SDK is a test-only dependency, not an approved production adapter. PostgreSQL TCP supports native array parameters, persistent sessions and a connection pool; Data API uses named parameters, explicit transaction IDs and independent calls, and does not accept array-valued input parameters. Drizzle can encode mapped array columns as cast strings, but raw arrays are not interchangeable. Do not rely on RLS session variables, cross-call advisory locks, temporary tables or session state. The repository currently types its database as `NodePgDatabase`; its raw `.rows` expectations and type contract must be checked against the Data API driver rather than assumed portable.

AWS lists Ireland Data API support from Aurora PostgreSQL 17.4 and auto-pause on supported newer engines; these feature floors do not establish that a specific minor is orderable or in standard support. Compose and CI use PostgreSQL 17; prefer a currently orderable compatible Aurora 17 minor and record the precise local/Aurora minors. If only a different major is approved, test both majors and review migrations, extensions, types and query semantics before choosing; do not silently change local Compose. With an authorized read-only AWS identity, before requesting a resource, capture UTC date, CLI version and output of:

```sh
aws rds describe-orderable-db-instance-options --region eu-west-1 --engine aurora-postgresql --db-instance-class db.serverless --query 'OrderableDBInstanceOptions[].EngineVersion' --output json
aws rds describe-db-engine-versions --region eu-west-1 --engine aurora-postgresql --query 'DBEngineVersions[].[EngineVersion,Status,EngineLifecycleSupport]' --output json
```

Intersect the results with the current [Data API region/version matrix](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.Aurora_Fea_Regions_DB-eng.Feature.Data_API.html), [auto-pause version requirements](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2-auto-pause.html), and [serverless requirements](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2.requirements.html). Confirm the selected exact version supports Data API, 0 minimum, 1 maximum and 600 seconds together and check standard-support dates. If any evidence is missing, stop; neither a feature floor nor these read-only commands alone proves the complete configuration.

#### Separately approved disposable AWS validation runbook

This is a **procedure, not authorization or a completed test**. Before execution, the owner must explicitly approve the account, region, exact engine, cost estimate, IAM/network design, synthetic-only dataset, start/end time and cleanup owner. Use an isolated account or environment, inventory and tags for every resource, an encrypted private cluster with no public endpoint, one serverless writer (0–1 ACU, 600-second pause), bounded test/Lambda concurrency of two, and a 36-hour maximum lifetime to include >24-hour idle. Configure budgets/alerts before creation; they are delayed and not hard caps. Use short-lived credentials, a dedicated encrypted Secrets Manager secret and narrowly scoped `rds-data` permissions on the test cluster, `secretsmanager:GetSecretValue` on that secret, necessary KMS access and minimal SQL privileges. Separate migration and application roles; deny production access. Do not print secret values, connection strings or synthetic payloads in logs. The non-VPC Lambda reaches AWS service endpoints; no public database socket, NAT, proxy or endpoint is assumed. Provision and delete only after separate approval.

1. Record selected engine/region, instance and cluster configuration, Drizzle/SDK versions, quotas, budget and timestamp. Confirm private networking, encryption, Data API enabled, secret access and allowed/denied IAM calls. Run local tests above and archive sanitized results. Select a dedicated empty database and capture `server_version`.
2. With the pinned Drizzle Data API driver and `drizzle-orm/aws-data-api/pg/migrator`, apply the committed B01 migration to the empty database, repeat it, and verify migration journal, tables, constraints and indexes. Reproduce the synthetic upgrade/failure/recovery test with a separate throwaway migration journal and schema; inspect the catalog and journal after failure before retrying. Capture each statement, transaction outcome and timing without credentials or payloads. Drizzle's migrator and AWS DDL timeout behavior must be observed, not inferred from TCP. Never blindly retry timed-out DDL: stop writes, determine whether it is still running, inspect schema and journal, then restore a verified snapshot or use a reviewed forward repair. `continueAfterTimeout` may leave DDL running; do not enable it without an explicit recovery plan.
3. Implement an adapter-neutral runner for the same assertions in `database.test.mjs` and `postgres-spike.test.mjs`, then run it through **both** the Data API driver and TCP against separate synthetic databases of the chosen major. The present TCP tests cannot be pointed at Data API. Exercise two users, each CRUD operation and forbidden cross-owner relationships, constraint failures, hostile parameter strings, null, UUID, JSON, exact numeric and bigint, offset timestamps and arrays. Compare normalized values without lossy numeric conversion. Check raw array input rejection and the mapped/cast representation separately. Verify bounded pagination, row and response limits with deliberate oversized synthetic values and document errors.
4. Exercise sequential statements with one transaction ID, commit and rollback; race independent transactions on the same row, test lock timeouts, expiration after three minutes idle and concurrent requests with the same ID. Check results and final state from a fresh call. Do not assume a TCP connection, session settings or advisory lock persists between API calls. Record errors including `DatabaseResumingException`, access denied, secret denial, invalid SQL, size limits and transaction expiry; distinguish SDK retries from driver behavior.
5. From a dedicated Lambda behind an HTTP API, measure warm calls, Lambda cold starts, pause after 600 seconds idle, resume, and resume after **more than 24 hours actually paused** using metrics/events rather than elapsed idle alone. Include end-to-end client, API Gateway, Lambda, Data API and database timing, multiple repetitions, failures and timeouts. Avoid health checks or connections that keep the writer awake. HTTP API has a 30-second integration limit; typical resume is about 15 seconds but >24h resume can exceed 30 seconds. A timeout is a failed synchronous experience, not proof the mutation rolled back.
6. For safe reads, use bounded exponential backoff with jitter and a deadline; `DatabaseResumingException` cancels that request and triggers resume. For mutations, test a durable principal-scoped idempotency key and operation record atomically committed with the mutation, then intentionally drop the client response after commit and reconcile by authorized status lookup before any retry. Verify concurrent duplicate submissions yield one effect. No exactly-once claim follows from HTTP retries. If this contract or deadline fails, evaluate asynchronous operations or the fallback; Data API's 45-second timeout and `continueAfterTimeout` can outlive HTTP API's deadline.
7. Record pass/fail/unverified, sanitized measurements and costs against each case; independently test the B02 auth/service path with both adapters. Destroy the test Lambda, HTTP API, cluster and instances, secret, IAM resources, log groups and any approved snapshots/backups, then check resource inventory, billing and delayed charges. Record deletion evidence and report leftovers to the owner. Never delete existing or production resources.

**Bounded spike cost inputs, not a quote (2026-12-28):** in the AWS Pricing Calculator use `eu-west-1`, Aurora Standard, one writer, at most 36 ACU-hours, 36 hours elapsed, 1 GB database storage, 0.1 million I/O, one secret for 36 hours, 10,000 Data API request units, 1,000 Lambda invocations with measured GB-seconds, 1,000 HTTP API calls, and 0.1 GB log ingestion/storage. Add backup/snapshot storage, KMS, secret requests, egress, taxes and any other metered resource. Using the explicitly unverified ADR placeholder $0.14/ACU-hour gives **up to $5.04 compute for 36 hours at 1 ACU**, not a total-bill ceiling; 36 hours of a $0.40/month secret is about $0.02 using 730 hours. Replace every placeholder with a dated Ireland calculator export before approval. Failed pause, cleanup delay, retained snapshots and retries increase cost. The ADR's fallback sensitivity model prices private Single-AZ RDS `db.t4g.micro`, 20 GB gp3, VPC Lambda and a NAT gateway (about $59–$85/month using unverified placeholders, plus transfer/tax); verify current regional prices and every AWS API egress path before selecting it.

**Follow-up contracts:** B02 must abstract the adapter and normalize result/error types, bound lists, enforce verified-principal isolation and implement/test idempotency and reconciliation; retain local TCP and prove the same service tests against real Data API before deployment. I02 needs owner-approved plan-only design, verified version, private networking, IAM/KMS, cost controls and pause/concurrency limits; no apply while blockers remain. I03 must provide an approved migration runner, timeout recovery, release/rollback and cleanup gates. W02 must show retryable warming/timeout states and reconcile ambiguous mutations without blindly repeating them. No task may treat mocks as proof of latency, compatibility or security.

#### Operations and follow-up

- Propose a **$10 monthly AWS Budget** (or billing-currency equivalent), alerting at 75% actual spend and 90% forecast spend, plus a higher emergency threshold; adjust only after owner review. Budgets are delayed alerts, not hard spending limits. Limit Lambda reserved concurrency, API throttles, queue retries and worker concurrency, and database max ACU; none caps all charges. Alert on spend, Aurora ACU/paused state, connections, storage, latency, HTTP errors/timeouts, Lambda errors/throttles/duration, queue age/DLQ and log ingestion. Set CloudWatch log 30-day retention and avoid logging credentials or user content.
- Enable encrypted automated backups with seven-day retention and point-in-time recovery, take a manual snapshot before migrations and test a restore at least quarterly. Proposed production targets: **RPO ≤24 hours** and **RTO ≤8 hours**; restoration, storage, retention and any cross-region copy require approval and pricing. A single writer or Single-AZ fallback has downtime risk.
- **B02:** retain local PostgreSQL and service-level tenant isolation; add adapter-independent migration, transaction and data-type tests for the spike. **I02:** blocked on owner approval and the spike; implement the selected serverless hosting, private data path, least-privilege IAM, controls and reproducible cost monitoring only after approval. **I03:** remains downstream of I02; design deployment, rollback, migration and environment isolation around the chosen adapter and approval gates. **A01:** design ownership-scoped asynchronous jobs, retries, confirmation and shared-service authorization; no MCP implementation or core dependency on AI.
- **Consequences:** The serverless path trades low idle compute for cold-resume latency, Data API constraints, operational uncertainty and potentially substantial active-use charges. Do not infer availability, latency, compatibility or costs from a proposed design.
- **Approval gate:** Before creating any AWS resource or enabling deployment, the owner must explicitly approve the region and residency assumptions, a dated Pricing Calculator estimate, monthly budgets and alerts, availability/scaling limits, backup retention and recovery targets, and security/IAM design. A proposed ADR, issue or PR review is not that approval. Until then, do not provision resources, deploy to production, or run `terraform apply`.
- **Pricing and service references:** [Aurora pricing](https://aws.amazon.com/rds/aurora/pricing/), [RDS PostgreSQL pricing](https://aws.amazon.com/rds/postgresql/pricing/), [Data API considerations](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.limitations.html), [Lambda pricing](https://aws.amazon.com/lambda/pricing/), [API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/), [SQS pricing](https://aws.amazon.com/sqs/pricing/), [Cognito pricing](https://aws.amazon.com/cognito/pricing/), [Secrets Manager pricing](https://aws.amazon.com/secrets-manager/pricing/), [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/), [S3 pricing](https://aws.amazon.com/s3/pricing/), [CloudFront pricing](https://aws.amazon.com/cloudfront/pricing/), [VPC pricing](https://aws.amazon.com/vpc/pricing/), [AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html).
