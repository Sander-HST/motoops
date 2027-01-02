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

- Read the issue's dependencies, relevant project instructions and current target branch. Verify required changes are merged and qualification evidence and human decisions are available before starting. A closed issue, checked box or label alone is not proof of readiness. Coordinate shared contracts and avoid overlapping work.
- Implement the smallest complete change. Add focused tests and update only affected documentation or ADRs. Escalate consequential ambiguities, missing evidence, scope changes and new costs; report blockers rather than bypassing checks.
- Open a PR with scope, linked issue, actual validation results, limitations and risks. An independent reviewer evaluates the current revision; address valid feedback and revalidate. Do not approve your own work or dismiss unresolved findings without evidence. If two repair attempts fail, report the blocker.
- Record hard prerequisites in the issue body under Dependencies and gates, using `#123` references (or `None`). Distinguish coordination from blocking dependencies; include required evidence and human decisions. Tracking issues may list child issues as a checklist but are not implementation tasks. Existing native relationships may remain; no new native links or status-label maintenance is required.
- Do not self-authorize readiness, downgrade risk or independently assign new tasks or close duplicates. Keep risk and approval requirements in the issue text; A2 still requires explicit human approval. Existing labels and automation gates must not be used to bypass stricter approval or dependency requirements. Propose follow-ups only within authorized scope.
- Follow existing GitHub review and branch protections. Agents must not merge, change repository/security settings, credentials or billing, or deploy without explicit maintainer authorization. Security, authentication, IAM, protected workflows, architecture, destructive migrations and production changes require explicit decisions. Native automation is configured by the maintainer, not by these instructions.
