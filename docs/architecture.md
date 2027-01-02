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
