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
corepack pnpm test:e2e
corepack pnpm build
```

Run `corepack pnpm format` to format files.
Start the frontend with `corepack pnpm --filter @torque-tend/web dev`; the command prints the local URL. `corepack pnpm --filter @torque-tend/web preview` serves a previously built frontend. The root test command also runs the frontend component tests.

The web app is a Vite/React shell with TanStack Router, Tailwind CSS and shadcn-style reusable components. It has protected routes, session lifecycle UX and a GraphQL client whose operation types are generated from `apps/api/schema.graphql`. The garage displays the authenticated user's motorcycle list from the API; maintenance remains a placeholder. Browser route protection is a user-experience boundary, not API authorization. `packages/contracts` is reserved for shared contracts, and `infrastructure` for future infrastructure code. Production identity verification is not implemented.

`corepack pnpm test:e2e` runs Playwright browser tests in Chromium. Install its browser once with `corepack pnpm exec playwright install chromium`; the suite starts a local Vite server and intercepts GraphQL responses to verify login, request identity, rendered data, expired sessions and API error UX without requiring a database. The API's PostgreSQL-backed GraphQL isolation and validation tests run separately as part of `corepack pnpm test`.

### Local API

The API listens on `127.0.0.1:3000` (or `PORT`) and requires a migrated local PostgreSQL database for readiness and authenticated queries. From the repository root, set `DATABASE_URL` as in the database section below, then run:

```sh
corepack pnpm --filter @torque-tend/api build
NODE_ENV=development AUTH_MODE=mock corepack pnpm --filter @torque-tend/api start
```

`GET /health` is public liveness; `GET /ready` is public and returns 503 when PostgreSQL is unavailable. `POST /graphql` provides `motorcyclesList`, `motorcycle(id: ID!)`, and `createMotorcycle(input: {name: String!})`. For local use only, send `x-dev-user: rider` (1–64 ASCII letters, digits, underscores or hyphens). The first request provisions a synthetic local user; a different header value represents a different user. **This header is not a credential**: never expose mock mode to untrusted clients or use real data. API mock authentication is enabled only with both `NODE_ENV=development` and `AUTH_MODE=mock`, and startup rejects it in any other `NODE_ENV`. The browser sends this header only when `VITE_AUTH_MODE=mock` is explicitly set in a Vite development server; production builds cannot enable it. Without mock mode, GraphQL operations fail closed; Cognito/production authentication is not implemented. Do not deploy this API until a real identity provider, verified credentials and deployment-specific network controls are implemented.

To run the frontend against this local API, start it with `VITE_AUTH_MODE=mock corepack pnpm --filter @torque-tend/web dev`; Vite proxies `/graphql` to `http://127.0.0.1:3000` by default. Override the proxy target with `GRAPHQL_API_PROXY` when the local API listens elsewhere. After changing API resolvers or frontend `.graphql` operations, regenerate the committed schema and TypeScript operation types with `corepack pnpm --filter @torque-tend/web generate`. This builds the API, writes the schema from the running NestJS code-first schema generator, then validates the operations against it and regenerates the types. Cognito remains future compatibility only; no browser Cognito flow or production authentication is implemented.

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

Pull requests and pushes to `main` run the CI workflow with the pinned Node and pnpm versions, a frozen lockfile, and a disposable PostgreSQL service for integration tests. It caches the pnpm store, runs lint, format, typecheck, API and unit tests, Playwright Chromium browser tests, and the production build; it also audits dependencies for high or critical vulnerabilities (`corepack pnpm audit --audit-level high`) and scans JavaScript and TypeScript with CodeQL. Audit, browser installation and scanning require network access; CodeQL results appear in GitHub code scanning. Actions are pinned to commit SHAs and the workflow does not deploy or require AWS credentials. GitHub branch protection must be configured separately if these checks should be required for merging.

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

Authentication establishes a verified principal at each external entry point. Local frontend mock mode sends the backend's `x-dev-user` selector only when explicitly configured for Vite development, and the API accepts it only with `NODE_ENV=development AUTH_MODE=mock`. This header and the browser route guard are not credentials; never enable or accept them in production. Cognito is a future identity-provider direction, not an implemented browser adapter or verified API auth mechanism. The API must independently verify credentials and establish its own trusted principal before application services authorize and validate operations regardless of caller. User-owned records and relationships must be scoped to the principal on create, read, update, and delete, including lookups by ID, nested fields, loaders, and tool calls. Ownership comes from the authenticated context, never a client-supplied user ID. Reject unauthorized operations without exposing another user's data. Explicitly public operations such as health checks must be identified separately.

Production identity verification, assistant tools, MCP, and deployment are **not implemented**. The API provides local mock authentication only when explicitly configured, and the initial motorcycle application service uses the principal-scoped database repository; the repository itself cannot authenticate its caller. Each external entry point and application service must include validation and permission tests at its boundary and isolation tests using at least two users.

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
- **Decision:** Verify credentials at each external boundary and pass a trusted principal to application services. Enforce authorization and input validation in shared services, not only in the UI or transport. The API's mock identity must be explicitly enabled by `NODE_ENV=development AUTH_MODE=mock`; it accepts `x-dev-user` only in that mode, provisions synthetic users and is not a credential. The browser uses this header only when `VITE_AUTH_MODE=mock` is explicitly set for a Vite development server. Production identity verification and the Cognito adapter remain future work; route guards are not authorization.
- **Consequences:** Unauthenticated and unauthorized requests fail closed. Test missing or invalid authentication, malformed input and cross-user access. The principal-scoped repository requires its caller to provide a verified principal; the API currently supplies a verified-in-mode development principal only.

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

#### Operations and follow-up

- Propose a **$10 monthly AWS Budget** (or billing-currency equivalent), alerting at 75% actual spend and 90% forecast spend, plus a higher emergency threshold; adjust only after owner review. Budgets are delayed alerts, not hard spending limits. Limit Lambda reserved concurrency, API throttles, queue retries and worker concurrency, and database max ACU; none caps all charges. Alert on spend, Aurora ACU/paused state, connections, storage, latency, HTTP errors/timeouts, Lambda errors/throttles/duration, queue age/DLQ and log ingestion. Set CloudWatch log 30-day retention and avoid logging credentials or user content.
- Enable encrypted automated backups with seven-day retention and point-in-time recovery, take a manual snapshot before migrations and test a restore at least quarterly. Proposed production targets: **RPO ≤24 hours** and **RTO ≤8 hours**; restoration, storage, retention and any cross-region copy require approval and pricing. A single writer or Single-AZ fallback has downtime risk.
- **B02:** retain local PostgreSQL and service-level tenant isolation; add adapter-independent migration, transaction and data-type tests for the spike. **I02:** blocked on owner approval and the spike; implement the selected serverless hosting, private data path, least-privilege IAM, controls and reproducible cost monitoring only after approval. **I03:** remains downstream of I02; design deployment, rollback, migration and environment isolation around the chosen adapter and approval gates. **A01:** design ownership-scoped asynchronous jobs, retries, confirmation and shared-service authorization; no MCP implementation or core dependency on AI.
- **Consequences:** The serverless path trades low idle compute for cold-resume latency, Data API constraints, operational uncertainty and potentially substantial active-use charges. Do not infer availability, latency, compatibility or costs from a proposed design.
- **Approval gate:** Before creating any AWS resource or enabling deployment, the owner must explicitly approve the region and residency assumptions, a dated Pricing Calculator estimate, monthly budgets and alerts, availability/scaling limits, backup retention and recovery targets, and security/IAM design. A proposed ADR, issue or PR review is not that approval. Until then, do not provision resources, deploy to production, or run `terraform apply`.
- **Pricing and service references:** [Aurora pricing](https://aws.amazon.com/rds/aurora/pricing/), [RDS PostgreSQL pricing](https://aws.amazon.com/rds/postgresql/pricing/), [Data API considerations](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/data-api.limitations.html), [Lambda pricing](https://aws.amazon.com/lambda/pricing/), [API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/), [SQS pricing](https://aws.amazon.com/sqs/pricing/), [Cognito pricing](https://aws.amazon.com/cognito/pricing/), [Secrets Manager pricing](https://aws.amazon.com/secrets-manager/pricing/), [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/), [S3 pricing](https://aws.amazon.com/s3/pricing/), [CloudFront pricing](https://aws.amazon.com/cloudfront/pricing/), [VPC pricing](https://aws.amazon.com/vpc/pricing/), [AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html).
