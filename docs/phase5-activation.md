# Phase 5 — activation rehearsal

This follow-up to #65 is a stacked, read-only proposal. Do not merge before #65 is manually reviewed and merged and the branch is retargeted to current main. The existing AGENTS.md restrictions remain in effect. The repository has an existing high-severity dependency audit blocker (#66); never bypass it.

## Execution contract

- The manually triggered rehearsal on protected main uses the existing decision engine twice, requiring a stable single candidate and unchanged checkout/base SHA. Missing or contradictory evidence stops it.
- A merge proposal records the PR number and exact head SHA. A simulated writer tests the SHA-bound REST payload and rejects failed merge responses. No real writer is installed, so these tests cannot merge a PR.
- An eligible dispatch is a proposal only. No assignment, issue closure, task initiation, or credit spending is performed.
- Only a maintainer-triggered workflow on main is allowed to query live candidates. PR jobs run tests with a read-only token. There are no scheduled or event-triggered writes, secrets, or privileged PR checkouts.
- Rehearsals are serialized per ref, independently of PR test runs. Validation failures report their reason; other error details are withheld to avoid exposing server responses or credentials.

## Activation prerequisites

1. Resolve the existing audit blocker (#66), manually review and merge #65, and run its live audit. Verify issue dependencies, trusted reviewers, CI source, and rule identifiers using real evidence.
2. Retarget this stacked PR to main, update it against current main, complete independent review and required CI, and manually merge. Run the executor rehearsal on main. Select a bounded positive A0 candidate with explicit owner-reviewed policy scope; validate denial scenarios, including A2 and changed metadata.
3. Before any merge writer is integrated, obtain explicit owner approval for the revised AGENTS.md merge authorization and write permissions. Re-run the complete eligibility gate immediately before a SHA-bound merge under normal branch protection, no bypass. Prefer a native actor only if its authorization, post-merge CI/release triggers, and policy guarantees can be verified. The GitHub Actions token normally suppresses subsequent push-triggered workflows, so do not simply add a contents-write token. Metadata and review races cannot be made atomic by the REST merge SHA parameter alone. Require a reviewed solution before live writes.
4. For autonomous dispatch, use a shared Copilot automation only if native credit limits and strict candidate/slot enforcement can be demonstrated. Require exactly 100 credits per run, 300 daily, 1500 weekly, and 5000 monthly. Daily/weekly/monthly limits stop new runs rather than sessions already in progress. No assignment token or alternative unmetered session may bypass the limits. The approved numbers are not currently applied settings.
5. Keep activation separate from this PR. No live writer, reviewer trust, schedule, assignment permission, or repository setting is enabled merely by merging the rehearsal. Require a kill switch, observable execution log, and separate owner-controlled activation. A2, ambiguous dependencies, security changes and deployment remain manual.

Official references:

- [GitHub token event behavior](https://docs.github.com/en/actions/concepts/security/github_token)
- [Copilot automation credit limits](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/create-automations)
