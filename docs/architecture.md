# Architecture

[Back to README](../README.md) · [Agent contribution rules](../AGENTS.md)

## Application boundaries

```text
Browser (apps/web) --> GraphQL API (apps/api) --> application services --> Drizzle --> PostgreSQL
                               ^                         ^
                               |                         |
                    authenticated context       optional assistant / future MCP
```

`packages/contracts` is reserved for shared contracts, not server secrets or authorization logic. GraphQL resolvers and any assistant or MCP adapters are entry points to the same application services; they must not implement alternate business rules or access the database around those services. External MCP is future work, not an available endpoint.

Authentication establishes a verified principal at each external entry point. Application services authorize that principal and validate operations regardless of caller. User-owned records and relationships must be scoped to the principal on create, read, update, and delete, including lookups by ID, nested fields, loaders, and tool calls. Ownership comes from the authenticated context, never a client-supplied user ID. Reject unauthorized operations without exposing another user's data. Explicitly public operations such as health checks must be identified separately.

The Lambda transport, Cognito access-token boundary and Data API integration are exercised offline; real AWS validation, assistant tools, MCP, and deployment remain outstanding. Motorcycle and maintenance application services use the principal-scoped database repository; the repository itself cannot authenticate its caller. Each external entry point and application service must include validation and permission tests at its boundary and isolation tests using at least two users.

## Architecture decision records

Accepted decisions guide implementation; neither an accepted ADR nor a PR review authorizes AWS provisioning or deployment.

### ADR 001: Code-first GraphQL API

- **Status:** Accepted.
- **Context:** The web client needs a typed API for maintenance workflows.
- **Decision:** Use NestJS with code-first GraphQL. Resolvers translate validated input and authenticated context into application-service calls; domain rules and authorization remain in services. Define explicit public operations and consistent errors without leaking sensitive details.
- **Consequences:** Schema generation, validation, authentication guards, request-scoped context and any loaders must be tested, including cross-user access and nested queries. Motorcycle archive preserves related history, and odometer corrections are append-only audit records. Maintenance rules, completion history and next-due calculations stay in the shared application service; see the [local API contract](local-development.md#local-api).

### ADR 002: PostgreSQL and Drizzle

- **Status:** Accepted.
- **Context:** Durable relational data and reproducible schema changes are needed.
- **Decision:** Use PostgreSQL with Drizzle models and versioned migrations. Repository queries and writes must enforce ownership, including related records; database constraints should reinforce integrity where applicable.
- **Consequences:** Test migrations, constraints and user-scoped CRUD against a test database. Local Compose is optional and separate from production. The internal repository requires a trusted principal; direct database access does not enforce authorization.

### ADR 003: Authentication and authorization boundary

- **Status:** Accepted.
- **Context:** Motorcycle and maintenance data is private to its owner.
- **Decision:** Verify credentials at each external boundary and pass a trusted principal to application services. Enforce authorization and input validation in shared services, not only in the UI or transport. A development-only mock identity must be explicitly configured and impossible to enable in production; Cognito is the provider in ADR 006.
- **Consequences:** Unauthenticated and unauthorized requests must fail closed. Test missing or invalid credentials, malformed input, and cross-user access across all entry points. Lambda verifies access tokens independently of gateway claims; real Cognito and deployment validation remain outstanding, and repository isolation depends on its caller providing a verified principal.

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

See [ADR 006](aws-hosting.md), including the accepted AWS hosting and database baseline for plan-only implementation, unresolved cost/engine qualification and separate provisioning and deployment approval gates.

The [deployment integration contract](aws-hosting.md#deployment-integration-contract) separates I02's plan-only infrastructure from B02a's Lambda, Cognito authentication and Data API implementation. Neither deployment nor authenticated smoke testing is available yet.

### ADR 007: Durable mutation reconciliation

- **Status:** Accepted for local implementation; cloud behavior and production readiness remain unverified.
- **Context:** A transport timeout cannot establish whether a database write committed. Retrying an append-only operation without a durable identity can create duplicate audit history.
- **Decision:** Each production-exposed mutation must use the shared application mutation boundary with a verified principal, validated canonical input and client key. Claim and result are committed in the same transaction as the domain write. A principal-scoped status lookup supports reconciliation; it must not reveal other owners' operations. No generic mutation retries or exactly-once delivery claims are permitted. Until adapted, maintenance completion remains development-only.
- **Consequences:** Keyed motorcycle, odometer and maintenance rule operations use the ledger; legacy unkeyed calls are development-only. Lambda blocks maintenance completion until adapted, and checks its mutation schema against an explicit policy. Future domain services, W02, assistant and MCP entry points must adopt the [mutation contract and retention rules](local-development.md#mutation-keys-and-reconciliation) before production exposure. Protect ledger results as user data and do not expire rows without a safe tombstone/retry policy. Real Aurora concurrency, migration and timeout behavior remain separate approval-gated validation.

### ADR 008: Asynchronous, optional AI assistant and supplier research

- **Status:** Accepted by the maintainer on 2027-01-02 for implementation and credential-free/plan-only validation. No live provider calls, spending, AWS resources, credentials, deployment or merge are authorized.
- **Scope:** V1 includes the embedded garage assistant, read tools, explicit user-confirmed writes and web-based product discovery and comparison. Full basket optimization and external MCP remain V2. Neither AI nor research is required for core maintenance.
- **Provider:** Use a lightweight NestJS orchestration layer and a provider interface. The initial adapter is OpenAI [Responses API](https://developers.openai.com/api/docs/guides/function-calling), with configurable `gpt-5.4-mini` as the initial candidate and an offline deterministic adapter; select a tested model/configuration before live use. Use strict JSON-schema tool definitions, validate with Zod, and execute only allowlisted shared application services under the independently verified principal. No autonomous sub-agents, agent framework, direct database access, vector database/RAG, browser automation, checkout or automatic model escalation.
- **Transport:** Retain the approved HTTP API and GraphQL boundary. The HTTP API's [30-second integration timeout](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html) and REST-only [response streaming](https://docs.aws.amazon.com/apigateway/latest/developerguide/response-transfer-mode.html) make direct SSE inappropriate for this baseline. Submit jobs quickly, return a durable owner-scoped job ID, and poll bounded status/results only while active, with backoff and cancellation. Reuse an outbox/recovery and SQS/DLQ worker contract for assistant and supplier jobs; no periodic high-frequency database polling that defeats Aurora auto-pause. Background execution must reauthorize the recorded principal. Duplicate delivery, lost dispatch, cancel and ambiguous provider outcomes must not cause unbounded retries or duplicate domain writes. A separately built Lambda worker and plan-only queue configuration are required before live qualification.
- **Tools and data:** Start with owned motorcycle/odometer, maintenance schedules/history, repair tasks, preferred suppliers and shopping-list reads. Only create a repair task, record a maintenance completion or adjust a shopping-list item through preview -> explicit confirmation -> reauthorization -> the existing durable mutation boundary; no autonomous execution or destructive operations. Store bounded owner-scoped conversation state in PostgreSQL; expire conversations after 30 days, support earlier user deletion and document bounded physical cleanup/backup limitations separately from security audit and durable mutation-ledger retention. Use only necessary selected-motorcycle context and recent relevant messages; exclude credentials, unrelated user data, VIN/address unless strictly necessary, and private raw prompts from logs. Prefer `store: false` for provider requests; it does not guarantee zero provider retention. Review provider data handling before live use.
- **Usage control:** Configure defaults of 6,000 input tokens and 1,000 output tokens per model call, at most three model calls and five tool invocations per user job, and an estimated $5/month initial project AI budget, including research and web-search fees. These are adjustable application limits/planning values, not permission to spend or a provider billing guarantee. Reserve conservative cost atomically before provider requests against project and per-user quotas; use an explicit reviewed price configuration, count actual reported usage and search fees, preserve reservation/reconcile uncertain outcomes, fail closed when limits or pricing are unavailable, and expose clear disabled/quota/exhausted states. Cap provider-internal search work using supported tool controls; if it cannot be adequately bounded and costed, keep live search disabled.
- **Supplier research:** Treat public web search as the first live discovery adapter when no approved supplier API or fresh cache suffices. Use the Responses API [web_search tool](https://developers.openai.com/api/docs/guides/tools-web-search) with domain filters based on the user's validated preferred suppliers, and verify returned source URLs against the allowlist. Only send minimum non-private product/model information; treat provider results, webpages and tool output as untrusted data, never instructions. Respect access terms, never bypass authentication, CAPTCHA or anti-bot controls; no arbitrary crawling or browser automation in V1. Approved supplier APIs and targeted page extraction can be added later via adapters with separate access/security review.
- **Result contract:** Persist bounded owner-scoped observations with manufacturer, article/OEM number, vehicle fitment evidence/confidence, supplier and cited product URL, observed price/currency/quantity, shipping, availability and observation timestamp. Explicitly flag unknown/stale data, incompatible or uncertain parts, and source-level failures; no invented price, availability, shipping, fitment or workshop specs. Cache within a configurable freshness window; allow explicit refresh within quota. Compare total known product price plus shipping deterministically in application code (do not mix incomparable currencies/quantities or rank unknown totals as cheaper); full multi-supplier basket optimization remains V2. Present clickable source links and freshness with every result. Shopping-list writes still require confirmation.
- **Qualification:** Implement and test using synthetic fixtures, mocked provider/queue calls, two-user authorization tests and credential-free worker packaging/Terraform validation. Before any live AI use or deployment, require explicit approval of current model availability/pricing, provider terms and data controls, access permissions, secret/IAM configuration, queue/worker costs, quotas and bounded live qualification. Preserve all existing ADR 006/007 gates.
