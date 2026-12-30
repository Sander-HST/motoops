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

## Shared agent delivery protocol (phase 1–2)

This protocol standardizes the four repositories without enabling automation. Existing repository-specific requirements, scoped instructions, ADRs, explicit qualification gates and approved release targets remain authoritative. Where requirements conflict, do not relax the stricter boundary.

### Readiness and scope

- Before starting, read the current issue, its linked decisions, relevant scoped instructions, and current target branch. Record the issue number, approved scope, allowed files, exclusions, validation commands, and one accountable task owner. Work from the latest approved base; check existing branches and PRs to avoid duplicate work.
- Use GitHub native "blocked by" relationships for explicit issue dependencies and keep rationale and conditional gates in issue text. Verify required PRs are merged, acceptance evidence exists, and explicit GO decisions are recorded; a closed issue or a label alone does not establish readiness. Unknown or ambiguous dependencies block the affected work. Contract-only parallelism explicitly allowed by the issue remains allowed.
- Tracking/umbrella issues are not implementation assignments. Do not retry a superseded all-in-one task. If work is too large, propose or, when authorized within the existing task scope, create small follow-up issues with clear prerequisites and acceptance criteria; preserve the parent contract. Never autonomously assign follow-ups, close duplicate issues, or start a new task merely because an issue closes.
- Decide reversible implementation details yourself within an approved contract. Prefer the smallest complete change, reuse existing patterns, fix relevant failures and document assumptions. Escalate only consequential ambiguities, missing evidence, external blockers, or changes outside approved scope; ask a concrete question and report what can safely be completed. Never fabricate success, bypass security controls or weaken acceptance criteria to unblock progress.

### Review and handover

- Deliver a focused PR linked to an issue (or explicit maintainer instruction for governance work). Use the repository's existing review, CI and release process. Include the commit under review, scope, changed files, validation commands and actual results, unrun checks, limitations, security/data implications and remaining work.
- An independent reviewer should evaluate the latest revision against the actual acceptance criteria and applicable tests. The implementation agent must not approve its own work or dismiss unresolved review findings without evidence. If new commits are pushed, revalidate the changed revision. Resolve legitimate feedback within scope; after two unsuccessful repair rounds, stop and explain the blocker rather than repeatedly retrying. This is guidance, not an enabled automated loop.
- The shared labels and proposed risk classifications are defined in [agent delivery conventions](docs/agent-delivery.md). Tags are advisory and do not authorize assigning agents, merging, deploying or changing settings. Never downgrade your own risk or mark a task ready without maintainer authorization.
- Phase 1–2 does **not** enable autonomous agent assignment, auto-approval, auto-merge or any deployment. Existing human merge approval remains required; security, authentication/authorization, IAM, secrets, protected workflow/policy changes, new costs, architecture decisions, destructive migrations and production changes require explicit maintainer decisions. No authority to change branch protection, credentials or billing is granted.
