# Agent contribution rules

These rules apply to work in this repository. See the [architecture and ADRs](docs/architecture.md) before changing contracts or boundaries.

## Branches and reviews

- Start only when dependency contracts are available. Work on a dedicated feature branch and keep each change within its issue; coordinate before editing files owned by another concurrent task.
- Open a small, independently reviewable PR describing scope, dependencies, tests, risks and exclusions. Update the relevant documentation and ADRs when a contract or workflow changes; propose a new or superseding decision when the architecture changes.
- Run the existing lint, format check, typecheck, tests and build commands in the README. Add focused tests for changed behavior, permissions, validation and user isolation where applicable. Report any checks not run and why.
- Do not merge any PR without explicit owner approval.

## Security and data

- Treat every external input and identity as untrusted. Enforce validation and authorization in shared application services, and scope user-owned data and related lookups to the authenticated principal for every operation and entry point.
- Never commit secrets, credentials, user data or proprietary workshop manuals. Use local-only configuration for development; never copy production credentials or data into local or test environments. Use synthetic test data.
- Keep AI optional. Assistant and future MCP tools must use the same service and authorization boundaries as the UI, and require confirmation for mutations.

## Approvals and scope

- Never modify live AWS resources, run `terraform apply`, or deploy to production without explicit owner approval. A proposed ADR or PR review is not approval for those actions.
- Do not add advertising, a vendor portal, a garage booking marketplace or professional workshop administration under the initial product scope.

## Working on issues

- Read the issue, native GitHub dependencies, relevant project instructions and current target branch. Wait for required changes and explicit qualification decisions; a closed issue or label alone is not proof of readiness. Use a focused branch, avoid overlapping work and coordinate shared contracts.
- Implement the smallest complete change. Add focused tests and update only affected documentation or ADRs. Escalate consequential ambiguities, missing evidence, scope changes and new costs; report blockers rather than bypassing checks.
- Open a PR with scope, linked issue, actual validation results, limitations and risks. An independent reviewer evaluates the current revision; address valid feedback and revalidate. Do not approve your own work or dismiss unresolved findings without evidence. If two repair attempts fail, report the blocker.
- Use native GitHub relationships for explicit dependencies. Tracking issues are not implementation tasks. Propose follow-up issues when needed; create them only within authorized scope. Do not independently assign new tasks or close duplicates.
- Existing labels remain useful: `agent:backlog` (queued), `agent:ready` (maintainer-approved), `agent:blocked`, `agent:needs-human`, `agent:tracking`; `risk:a0` (low), `risk:a1` (conditional), `risk:a2` (human decision). Do not self-authorize readiness or downgrade risk.
- Follow existing GitHub review and branch protections. Agents must not merge, change repository/security settings, credentials or billing, or deploy without explicit maintainer authorization. Security, authentication, IAM, protected workflows, architecture, destructive migrations and production changes require explicit decisions. Native automation is configured by the maintainer, not by these instructions.
