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

Run `corepack pnpm format` to format files. Start the frontend with `corepack pnpm --filter @torque-tend/web dev`; the command prints the local URL. `corepack pnpm --filter @torque-tend/web preview` serves a previously built frontend. The root test command also runs the frontend component tests.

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

### Existing local database after the rename

The previous default database and user were both `motoops`. To retain an existing database, keep its original `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` in `.env` and use the original Compose project name and volume configuration. Compose normally derives the project name from the directory, so renaming the directory can otherwise select a different volume. Stop the old service first, then use `docker compose -p <original-project-name> up -d` (and the same `-p` value for subsequent commands). Inspect `docker volume ls` if needed to identify the original project and its `postgres_data` volume. The new defaults do not rename a database or user in an initialized volume.

To initialize a fresh database instead, use the new `.env.example` values and a local-only password, choose an unused Compose project name, verify that its `postgres_data` volume does not already exist with `docker volume ls`, then run `docker compose -p <unused-project-name> up -d`. Stop any other service using port 5432 first. Keep using that project name for subsequent Compose commands. Neither option deletes or migrates an existing volume.

## Continuous integration

Pull requests and pushes to `main` run the CI workflow with the pinned Node and pnpm versions and a frozen lockfile. It caches the pnpm store, runs the local checks above, audits all dependencies for high or critical vulnerabilities (`corepack pnpm audit --audit-level high`), and scans JavaScript and TypeScript with CodeQL. Audit and scanning require network access; CodeQL results appear in GitHub code scanning. Actions are pinned to commit SHAs and the workflow does not deploy or require AWS credentials. GitHub branch protection must be configured separately if these checks should be required for merging.

## Project execution

Work is organized into small, independently reviewable GitHub issues. Each issue should specify dependencies, exact scope, acceptance criteria, tests, and explicit exclusions. Agents work on dedicated branches and open PRs; they must never merge, run `terraform apply`, deploy to production, or modify live AWS resources without owner approval.

Start with the foundation and architecture/cost decisions before implementation or provisioning. See GitHub Issues for the execution roadmap.

See [AGENTS.md](AGENTS.md) for contribution, security, and approval rules.

## Architecture

The web shell runs independently of the API; business functionality is not implemented. The following is the intended boundary, subject to the decisions below:

```text
Browser (apps/web) --> GraphQL API (apps/api) --> application services --> Drizzle --> PostgreSQL
                               ^                         ^
                               |                         |
                    authenticated context       optional assistant / future MCP
```

`packages/contracts` is reserved for shared contracts, not server secrets or authorization logic. GraphQL resolvers and any assistant or MCP adapters are entry points to the same application services; they must not implement alternate business rules or access the database around those services. External MCP is future work, not an available endpoint.

Authentication establishes a verified principal at each external entry point. Application services authorize that principal and validate operations regardless of caller. User-owned records and relationships must be scoped to the principal on create, read, update, and delete, including lookups by ID, nested fields, loaders, and tool calls. Ownership comes from the authenticated context, never a client-supplied user ID. Reject unauthorized operations without exposing another user's data. Explicitly public operations such as health checks must be identified separately.

Production authentication, authorization, database access, migrations, assistant tools, MCP, and deployment are **not implemented**. Each implementation must include validation and permission tests at its boundary and isolation tests using at least two users; the present smoke test does not establish these guarantees.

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
- **Consequences:** Test migrations, constraints and user-scoped CRUD against a test database. Local Compose is optional and separate from production; there are no models or migrations yet.

### ADR 003: Authentication and authorization boundary

- **Status:** Accepted.
- **Context:** Motorcycle and maintenance data is private to its owner.
- **Decision:** Verify credentials at each external boundary and pass a trusted principal to application services. Enforce authorization and input validation in shared services, not only in the UI or transport. A development-only mock identity must be explicitly configured and impossible to enable in production; an identity provider and session implementation remain to be selected.
- **Consequences:** Unauthenticated and unauthorized requests must fail closed. Test missing or invalid credentials, malformed input, and cross-user access across all entry points. No authentication or isolation is implemented yet.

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
