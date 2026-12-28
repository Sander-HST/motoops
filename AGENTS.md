# Agent contribution rules

These rules apply to work in this repository. See the [architecture and proposed ADRs](README.md#architecture) before changing contracts or boundaries.

## Branches and reviews

- Start only when dependency contracts are available. Work on a dedicated feature branch and keep each change within its issue; coordinate before editing files owned by another concurrent task.
- Open a small, independently reviewable PR describing scope, dependencies, tests, risks and exclusions. Update the README and relevant ADRs when a contract or workflow changes; propose a new or superseding decision when the architecture changes.
- Run the existing lint, format check, typecheck, tests and build commands in the README. Add focused tests for changed behavior, permissions, validation and user isolation where applicable. Report any checks not run and why.
- Do not merge any PR without explicit owner approval.

## Security and data

- Treat every external input and identity as untrusted. Enforce validation and authorization in shared application services, and scope user-owned data and related lookups to the authenticated principal for every operation and entry point.
- Never commit secrets, credentials, user data or proprietary workshop manuals. Use local-only configuration for development; never copy production credentials or data into local or test environments. Use synthetic test data.
- Keep AI optional. Assistant and future MCP tools must use the same service and authorization boundaries as the UI, and require confirmation for mutations.

## Approvals and scope

- Never modify live AWS resources, run `terraform apply`, or deploy to production without explicit owner approval. A proposed ADR or PR review is not approval for those actions.
- Do not add advertising, a vendor portal, a garage booking marketplace or professional workshop administration under the initial product scope.
