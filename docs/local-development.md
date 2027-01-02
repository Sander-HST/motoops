# Local development

[Back to README](../README.md)

## Setup

Use Node.js 24.22.1 (see `.nvmrc`) and Corepack. Corepack selects the pnpm version pinned in `package.json`:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm format:check
corepack pnpm typecheck
corepack pnpm test
corepack pnpm test:e2e
corepack pnpm build
corepack pnpm package:lambda-preview
```

Run `corepack pnpm format` to format files.
Start the frontend with `corepack pnpm --filter @torque-tend/web dev`; the command prints the local URL. `corepack pnpm --filter @torque-tend/web preview` serves a previously built frontend. The root test command also runs the frontend component tests.

`corepack pnpm package:lambda-preview` builds the existing API and stages its compiled `dist/` modules, production dependency closure, ESM package metadata, and Drizzle migration files into `artifacts/non-deployable-lambda-preview/torque-tend-api-NON-DEPLOYABLE-preview.zip`. The adjacent manifest and `.sha256` file record the source commit, pinned Node.js/pnpm versions, file hashes, and an explicit `deployable: false`/`lambda_handler: null` status. The command uses `pnpm deploy --prod --legacy` to support this workspace's current pnpm configuration. Its ZIP uses sorted paths, fixed 1980 timestamps, and deterministic Node zlib compression; the packaging regression test rebuilds it and compares the ZIP hash. Generated files are ignored. This is a package-layout preview only: it includes no Lambda handler or HTTP event adapter, must not be deployed or promoted, and does not change the production HTTP startup guard.

The web app has protected routes, session lifecycle UX and generated GraphQL operation types. Its garage displays the authenticated user's motorcycle list; maintenance remains a placeholder. Browser route protection is a user-experience boundary, not API authorization. `packages/contracts` is reserved for shared contracts, and `infrastructure` for future infrastructure code.

Start the frontend against the local API with `VITE_AUTH_MODE=mock corepack pnpm --filter @torque-tend/web dev`. Vite proxies `/graphql` to `http://127.0.0.1:3000`; override the target with `GRAPHQL_API_PROXY`. The browser sends `x-dev-user` only when mock mode is explicitly configured in Vite development; the development adapter and mock sign-in UI are removed from production builds.

After changing API resolvers or frontend `.graphql` operations, regenerate the committed schema and types with `NODE_ENV=development AUTH_MODE=mock DATABASE_URL=postgresql://localhost/torque_tend corepack pnpm --filter @torque-tend/web generate`. Schema generation requires valid local configuration but does not connect to the database.

Install Chromium once with `corepack pnpm exec playwright install chromium`, then run `corepack pnpm test:e2e`. The browser suite starts a local Vite server and intercepts synthetic GraphQL responses to test login, request identity, rendered data, expired sessions and API errors without a database. PostgreSQL-backed validation and isolation tests run separately with `corepack pnpm test`.

### Local API

The API listens on `127.0.0.1:3000` (or `PORT`) and requires a migrated local PostgreSQL database for readiness and authenticated queries. From the repository root, set `DATABASE_URL` as in the database section below, then run:

```sh
corepack pnpm --filter @torque-tend/api build
NODE_ENV=development AUTH_MODE=mock corepack pnpm --filter @torque-tend/api start
```

`GET /health` is public liveness; `GET /ready` is public and returns 503 when PostgreSQL is unavailable. `POST /graphql` provides motorcycle list/get/create/update/delete/archive/restore operations, plus `odometerReadings(motorcycleId)`, `addOdometerReading(input)` and `correctOdometerReading(input)`. Maintenance operations include `maintenanceTemplates`, `createMaintenanceTemplate`, `updateMaintenanceTemplate`, `deleteMaintenanceTemplate`, `completeMaintenance`, `maintenanceHistory(motorcycleId)` and `maintenanceSchedule(motorcycleId)`. Each rider creates and edits their own interval rules; no factory intervals or assumed completion history are supplied. A rule must define a positive mileage interval, a positive calendar-month interval (at most 12,000 months), or both. Updating interval values is the per-rider override. A schedule is based only on that rider's rules, completed events, and recorded odometer history; it reports `neverCompleted` until an event is recorded, or `needsInterval` when a legacy rule has no supported interval. When both thresholds are available, the schedule is due as soon as either threshold is reached. A missing completion odometer leaves its mileage threshold unknown. `nextDueKilometers` is a string to preserve thresholds beyond GraphQL's signed 32-bit integer range. Deleting a rule with completion history is rejected so the history retains its rule association. Input timestamps must include `Z` or a numeric UTC offset; they are stored as instants and calendar-month due dates are calculated in UTC, clamping to the final day when needed. The default motorcycle list excludes archived motorcycles; pass `includeArchived: true` to include them. Archiving is reversible and preserves history; archived motorcycles do not accept new readings, corrections or maintenance completions. A motorcycle with odometer history cannot be hard-deleted; archive it instead. Odometer readings are append-only. A correction creates a new reading linked to the prior reading by `correctionOfId` and records a required reason; it never changes or removes the earlier audit record.

For local use only, send `x-dev-user: rider` (1–64 ASCII letters, digits, underscores or hyphens). The first request provisions a synthetic local user; a different header value represents a different user. **This header is not a credential**: never expose mock mode to untrusted clients or use real data. Mock authentication is enabled only with both settings above, outside Lambda and Data API mode. Without it, local GraphQL operations fail closed. The local TCP HTTP entry point refuses Cognito, production and Lambda startup; the Lambda entry point is separate.

GraphQL validation errors use `BAD_USER_INPUT`, missing or invalid authentication uses `UNAUTHENTICATED`, and unexpected errors use `INTERNAL_SERVER_ERROR` without internal details. Resolver authentication errors are GraphQL errors in an HTTP 200 response; they are not HTTP 401/403. Health endpoints are explicitly public; other HTTP handlers are denied by default. Generate the current schema to stdout with `corepack pnpm --filter @torque-tend/api schema` after building. Motorcycle lookups use a per-request, principal-bound DataLoader for deduplication; its batch function currently performs scoped individual lookups, not a bulk SQL query. Never share loaders across requests or users.

### Lambda artifact and runtime

With the pinned Node.js and pnpm versions and a frozen install, run `corepack pnpm package:lambda-release`. The generated, ignored `artifacts/lambda-release/torque-tend-api-lambda-release.zip` contains root `lambda.js` exporting `handler`, ESM `package.json`, compiled `dist/`, production `node_modules/` and `drizzle/` migration assets. Lambda uses runtime `nodejs24.x`, handler `lambda.handler`, and HTTP API payload format 2.0. The archive uses sorted entries and fixed timestamps. Its adjacent manifest records file hashes, toolchain, source commit, dirty-tree status, and archive SHA-256; the `.sha256` sidecar can be checked with `sha256sum -c` from the artifact directory. I03 must build from a clean reviewed commit, verify the checksum and manifest, and promote the same immutable artifact; this repository does not yet wire a release pipeline. A release-compatible ZIP is not approval to deploy: cloud validation and explicit owner approval remain mandatory.

Lambda requires `AUTH_MODE=cognito`, `COGNITO_ISSUER`, `COGNITO_CLIENT_ID`, `COGNITO_REQUIRED_SCOPE=torquetend/access`, `DB_MODE=data-api`, `DB_CLUSTER_ARN`, `DB_SECRET_ARN`, `DB_NAME` and `AWS_REGION`. Configuration identifies resources but must not contain secret values. Startup fails closed on invalid or missing configuration; there is no mock or TCP database fallback. Lambda caches a successfully initialized application per execution environment but not the request, principal or DataLoader. Cold starts and database resume can exceed the HTTP API deadline.

`POST /graphql` requires a verified access token at the application boundary even when API Gateway authorizes it. `GET /health` is public liveness. `GET /ready` checks application initialization, not database availability, so periodic probes do not wake Aurora. `OPTIONS` is separate from authentication; I02 must configure a restrictive allowed SPA origin, methods and headers at API Gateway. Other paths and methods are rejected. Responses containing authenticated data must not be cached. The SDK does not retry writes; designated reads use bounded retries on database resuming, while an ambiguous mutation must be reconciled as described below. A timeout does not establish rollback.

The same package includes the [configured migration runner](#database-migrations-fixtures-and-tests) and assets: from an unpacked artifact, run `node dist/db/migrate-command.js` only in a separately approved migration environment with `DB_MIGRATE_CONFIRM=true` and the Data API configuration. Migrations are never part of request bootstrap. Offline signed-token and mocked Data API tests are not evidence of real Cognito, Aurora, IAM, latency or migration behavior. Do not provision resources, deploy or run cloud checks without separate owner approval.

#### W02/I02 Cognito contract

The Lambda entry point validates startup settings `AUTH_MODE=cognito`, `COGNITO_ISSUER=https://cognito-idp.<region>.amazonaws.com/<region>_<pool-id>`, `COGNITO_CLIENT_ID=<public-app-client-id>`, `COGNITO_REQUIRED_SCOPE=torquetend/access`, and `DB_MODE=data-api` with the database settings below. Production and Lambda mode cannot use mock or TCP. The verifier uses the issuer's JWKS, accepts only RS256 access tokens with exact issuer, expiration, `token_use=access`, exact `client_id`, required scope and a nonempty `sub`; it rejects ID tokens and errors without exposing token or JWKS details. It does not trust gateway claims. JWT keys are cached and refreshed on unknown key IDs. JWKS/network failures fail closed.

I02 must provide the public issuer, public app client ID, Cognito hosted OAuth domain, authorization/token/logout endpoints, and the exact callback/logout URLs. These are public configuration, not credentials. Configure the web build with:

```sh
VITE_AUTH_MODE=oidc
VITE_OIDC_ISSUER=https://cognito-idp.<region>.amazonaws.com/<pool-id>
VITE_OIDC_CLIENT_ID=<public-app-client-id>
VITE_OIDC_AUTHORIZATION_ENDPOINT=https://<hosted-domain>/oauth2/authorize
VITE_OIDC_TOKEN_ENDPOINT=https://<hosted-domain>/oauth2/token
VITE_OIDC_LOGOUT_ENDPOINT=https://<hosted-domain>/logout
VITE_OIDC_CALLBACK_URL=https://<app-origin>/auth/callback
VITE_OIDC_LOGOUT_URL=https://<app-origin>/login
VITE_OIDC_SCOPE="openid torquetend/access"
VITE_GRAPHQL_ENDPOINT=https://<api-origin>/graphql
```

For local development, use `VITE_AUTH_MODE=mock` instead; it remains cloud-independent. Do not copy real values or credentials into `.env.example`, tests, screenshots or artifacts. All `VITE_` values are public browser data: never configure a client secret. The SPA validates HTTPS issuer and OAuth endpoints (except same-origin localhost callback/logout in local OIDC development), requires an exact same-origin callback/logout URL, and fails closed on missing or invalid settings. `VITE_OIDC_SCOPE` must include both `openid` and `torquetend/access`.

The SPA uses the maintained `oidc-client-ts` library for authorization code flow, PKCE S256, state and callback handling, and `jose` to verify the OIDC ID token signature (RS256), issuer, audience, subject and expiry against the issuer-derived JWKS. It generates and explicitly sends a cryptographically random nonce and verifies it on callback; do not rely on a decoded profile claim alone. The server remains the authority for access-token verification and authorization. The SPA sends the **access token**, not the ID token, in the `Authorization` header using the OAuth `Bearer` scheme; neither token is logged or placed in a URL.

The OIDC library stores its user (including access/refresh tokens) and short-lived PKCE/state transaction in tab-scoped `sessionStorage`, never `localStorage`. This permits reload restoration in that tab and limits persistence to the tab lifetime; tokens remain exposed to same-origin script execution, so maintain the existing XSS controls. When a refresh token is available, the adapter uses one refresh-token grant 60 seconds before access-token expiry, with no background iframe or automatic renewal loop. Refresh failure, missing refresh capability at expiry, or invalid stored OIDC data clears the session and requires sign-in. The timer is rearmed from the refreshed expiry. Callback query/fragment parameters are removed from browser history before error handling. Cognito sign-out clears local state first, then redirects to its Hosted UI `/logout` endpoint with `client_id` and the registered `logout_uri` (not `post_logout_redirect_uri`).

Protected-route return targets accept only validated same-origin paths; external, protocol-relative, backslash-containing, login and callback targets are discarded. The callback route is outside the protected route tree so a new browser session can complete restoration before protected navigation.

The gateway must require the same issuer, client and scope; direct invocation must be restricted and the application must still verify the raw token. Configure API Gateway CORS for the exact SPA origin, `POST`/`OPTIONS`, and `authorization,content-type`; gateway 401/403/503 responses must also include matching CORS headers. If CORS is missing on an error response, browser `fetch` exposes only a network failure and the client cannot distinguish auth from warming. HTTP 401 expires the matching active session; HTTP 403 is a permission error and does not sign the user out. GraphQL `UNAUTHENTICATED` within HTTP 200 also expires only the request's still-current session. Browser route protection remains UX only; application services enforce owner-scoped access.

The generic client retries at most two times (bounded exponential delay with jitter) for safe typed reads only: HTTP 503 or GraphQL `SERVICE_UNAVAILABLE` with `retryable: true`. It does not retry network/CORS failures, 401/403, or non-retryable GraphQL errors. Typed mutations are never retried; a 502/503/504 mutation response is reported as `MUTATION_OUTCOME_UNKNOWN`, and `RECONCILIATION_UNAVAILABLE` remains distinct. No write UI is exposed. Before any mutation UI is added, persist its operation, canonical input and durable client key, then reconcile using the documented principal-scoped `mutationStatus` contract; never blindly repeat a mutation.

**Credential-free I03a offline inputs:** use synthetic public config values, a local mocked authorize/token/logout endpoint, a locally generated signed RS256 ID-token/JWKS fixture, and a synthetic GraphQL endpoint. The callback path is `/auth/callback`; test callback URL cleanup, access-token header use, denied/mismatched state and nonce, refresh/expiry behavior, 401/403/CORS and bounded read retry, logout `client_id`/`logout_uri`, and two-user response isolation. Unit tests use signed local fixtures and mocked endpoints. Real Cognito or browser-to-Lambda smoke testing is separately approved and remains unrun; no AWS resources or credentials are prerequisites for these tests.

Migration `0003_cultured_valkyrie` uniquely maps verified `(issuer, sub)` to a generated internal user ID. Concurrent first requests converge on one user; synthetic `development:` identities remain separate. Email, client-supplied user IDs and unverified gateway events never determine ownership. Services, per-request loaders and the mutation ledger continue to use the internal principal. Maintenance mutations remain unavailable outside local mock mode until they use the durable mutation boundary. Real AWS routing and Cognito provisioning remain unvalidated.

#### Mutation keys and reconciliation

The motorcycle create/update/archive/restore/delete, odometer add/correct, and `createMaintenanceTemplate`, `updateMaintenanceTemplate`, and `deleteMaintenanceTemplate` mutations accept an additive nullable `idempotencyKey: String` argument. In local mock mode only, omitting it preserves legacy behavior **without deduplication**. Everywhere else it is required; a missing ledger or transaction failure never falls back to an unkeyed write. `completeMaintenance` remains local-mock-only; Lambda rejects it at validation with `BAD_USER_INPUT`. Lambda startup checks the GraphQL mutation schema against an explicit policy so unregistered mutations cannot be silently exposed.

Generate a fresh random opaque key for each intended action (for example a UUID); accepted keys contain 1–128 ASCII letters, digits, `.`, `_`, `~`, or `-`. Do not include personal data or credentials in a key. Save the key, exact operation and input before sending, associate them with the current authenticated account, and retain them until the outcome is resolved. Never reuse a key for another intent, even after a timeout, a rollback, account deletion, data restore, or ledger cleanup. A key is scoped to the verified internal owner **and** operation; it is not authorization. The key is bound to version-1 canonical validated input (trimmed text, normalized UUIDs and timestamps; omitted VIN on motorcycle creation and omitted intervals on maintenance rule creation equal null). For maintenance rule updates, omitted intervals preserve existing values and remain distinct from explicit null, which clears them. A changed input under the same owner/operation/key returns `IDEMPOTENCY_CONFLICT`; create a new key only for a genuinely new action.

Example (the same key and input may be submitted again only as the same intent):

```graphql
mutation {
  addOdometerReading(
    idempotencyKey: "a0b1c2d3-e4f5-4678-9012-abcdefabcdef"
    input: {
      motorcycleId: "a0b1c2d3-e4f5-4678-9012-abcdefabcdef"
      kilometers: 1200
      recordedAt: "2025-01-01T00:00:00Z"
    }
  ) {
    id
    kilometers
  }
}
```

After a timeout, lost response, or `MUTATION_OUTCOME_UNKNOWN`, first query:

```graphql
query {
  mutationStatus(
    operation: "addOdometerReading"
    key: "a0b1c2d3-e4f5-4678-9012-abcdefabcdef"
  ) {
    state
    result
  }
}
```

`COMMITTED` returns the original complete application result as a JSON string (including `"null"` or `"false"`); it is a snapshot, not a fresh domain read. `NOT_FOUND` means no committed ledger row was visible at that instant, **not** that an earlier request cannot still commit. It also covers another owner's key and rolled-back operations. The caller may safely submit the exact same operation, key and canonical input again through this boundary; concurrent claims serialize, but an in-flight transaction can delay the request. Never issue an unkeyed write or substitute a fresh key to resolve uncertainty. `RECONCILIATION_UNAVAILABLE` means both logical status-read attempts failed; each Data API read can itself retry a resuming database in a bounded way. Use bounded client-side backoff with jitter and a deadline for reads, show a warming/unknown state, and resume reconciliation later rather than looping indefinitely. `IDEMPOTENCY_KEY_REQUIRED` and `IDEMPOTENCY_CONFLICT` are deterministic client errors; invalid keys/operations use `BAD_USER_INPUT`. A domain or database failure during a keyed transaction is conservatively reported as `MUTATION_OUTCOME_UNKNOWN`, even if it actually rolled back.

W02 must regenerate its schema and typed operations after integration, persist the pending key/input across navigation and reconnects, and implement these states before exposing these mutations. The optional schema argument keeps old local clients working, but they do not get durable retry safety. Lambda and any assistant/MCP caller must use the same verified-principal application boundary and confirmation/authorization rules; no transport may implement automatic generic write retries. The configured Data API client disables SDK retries (`maxAttempts: 1`); injected test clients must not be used as a production retry policy.

Migration `0002_nice_infant_terrible` adds `mutation_operations`, unique on `(owner_id, operation, client_key)`, with a versioned SHA-256 fingerprint and a JSON result. Claim, domain write and result are committed in one transaction. Rolled-back claims are not retained, and a committed row is retained indefinitely until its user is deleted; there is no automatic expiration or cleanup. Results can contain user data and fingerprints can reveal low-entropy inputs through guessing: protect database access and backups, never log keys, inputs, fingerprints or results, and apply the same deletion/access controls as domain data. Before any future retention or restore policy, design a durable tombstone and retry horizon; deleting ledger history can allow a delayed request to execute again. This is deduplication of committed effects, not exactly-once message delivery.

For an existing clone, update the remote URL:

```sh
git remote set-url origin https://github.com/Sander-HST/torque-tend.git
```

For the local PostgreSQL service, copy `.env.example` to `.env`, set a local-only `POSTGRES_PASSWORD`, and run:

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

`DB_MODE` defaults to `tcp`; local development continues to use `DATABASE_URL` and PostgreSQL 17. `DB_MODE=data-api` requires `DB_CLUSTER_ARN`, `DB_SECRET_ARN`, `DB_NAME`, and `AWS_REGION`; invalid, incomplete, or region-mismatched configuration fails closed. The separate Lambda entry point requires the Data API adapter; the local TCP HTTP entry point remains guarded against production startup.

The existing `db:migrate` command remains the local Drizzle Kit workflow. The controlled adapter-aware runner is `corepack pnpm --filter @torque-tend/api db:migrate:configured` after `corepack pnpm --filter @torque-tend/api build`. For Data API, set `DB_MODE=data-api` and `DB_MIGRATE_CONFIRM=true` for that command; migrations are never run during application bootstrap or requests. On a Data API timeout, stop and inspect the migration journal and schema before retrying: DDL may still be running, and a client timeout does not establish rollback. The runner does not enable `continueAfterTimeout` and emits sanitized errors.

List queries retain their existing array result shape and accept optional `limit` and opaque `cursor` arguments. Every query is owner-scoped, uses deterministic keyset ordering and defaults to at most 100 records; limits outside 1–100 and malformed or wrong-shape cursors are rejected. Request the returned record's `cursor` field and pass the last row's value to continue. Adapter results are rejected, never truncated, above 60 KiB per row or 900 KiB per result to stay below Data API's 64 KiB row and 1 MiB response limits. The maintenance schedule internally walks bounded pages so its existing calculations do not omit later history.

JSON/JSONB values use the same lossless parser for TCP and Data API results: safe integer literals remain numbers, while fractional, exponent-form, or unsafe integer literals remain strings to avoid JavaScript precision loss.

The workspace overrides Drizzle Kit's transitive `@esbuild-kit/core-utils` esbuild version to avoid a known development-server advisory, Apollo Server's `@graphql-tools/utils` to a patched version, and Nest GraphQL's `ws` to 8.23.4 for GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w, and GHSA-25qv-j4h4-x525. Revisit these overrides when upstream updates those dependencies.

The models include user-owned motorcycles, odometer readings, maintenance templates and events, repairs, suppliers, and parts, with creation and update timestamps. Owner-qualified foreign keys reject cross-user relationships; deleting a referenced template, supplier, or repair requires removing its references first. User deletion cascades to owned data.

`forPrincipal` in `apps/api/src/db/store.ts` is an internal repository boundary: its caller must supply a **verified** `{ userId }` derived from authentication, never from request input. It validates inputs, assigns ownership itself, and scopes every CRUD query; missing records and other users' records have the same result. The local API provisions development mock users; the Cognito boundary maps verified identities for Lambda. Do not expose the database connection, unscoped SQL, or principal selection to clients; there is no PostgreSQL row-level security. Database constraints reinforce relationship integrity, but they do not authorize direct SQL access.

### Existing local database after the rename

The previous default database and user were both `motoops`. To retain an existing database, keep its original `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` in `.env` and use the original Compose project name and volume configuration. Compose normally derives the project name from the directory, so renaming the directory can otherwise select a different volume. Stop the old service first, then use `docker compose -p <original-project-name> up -d` (and the same `-p` value for subsequent commands). Inspect `docker volume ls` if needed to identify the original project and its `postgres_data` volume. The new defaults do not rename a database or user in an initialized volume.

To initialize a fresh database instead, use the new `.env.example` values and a local-only password, choose an unused Compose project name, verify that its `postgres_data` volume does not already exist with `docker volume ls`, then run `docker compose -p <unused-project-name> up -d`. Stop any other service using port 5432 first. Keep using that project name for subsequent Compose commands. Neither option deletes or migrates an existing volume.

## Continuous integration

Pull requests and pushes to `main` run the CI workflow with the pinned Node and pnpm versions, a frozen lockfile, and a disposable PostgreSQL service for integration tests. It caches the pnpm store, runs the local checks above, audits all dependencies for high or critical vulnerabilities (`corepack pnpm audit --audit-level high`), and scans JavaScript and TypeScript with CodeQL. After the quality checks pass, CI uploads `apps/web/dist` as `web-preview-<github.sha>` for seven days; on pull requests this SHA identifies the checked-out merge commit. It is an inspection artifact, not a production release. Audit and scanning require network access; CodeQL results appear in GitHub code scanning. Actions are pinned to commit SHAs and the workflow does not deploy or require AWS credentials. GitHub branch protection must be configured separately if these checks should be required for merging.
