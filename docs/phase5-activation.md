# Phase 5 — activation rehearsal

#65 and #67 were manually merged into main, #66 was closed after its security fix, and #50 is closed. Main CI was green. The existing AGENTS.md restrictions remain in effect. Recheck all live prerequisites before any action.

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


## Phase 5C — bounded candidate #69 and owner-only rehearsal

On 2026-12-31, the first owner-triggered main [audit](https://github.com/Sander-HST/torque-tend/actions/runs/52979370983) passed 31 synthetic tests and denied all 21 open issues. The [executor rehearsal](https://github.com/Sander-HST/torque-tend/actions/runs/52979444689) failed closed because the ruleset could not be fully verified. The owner UI showed ruleset 30688491 active for main, no bypass actors, required quality/codeql checks, current base, resolved conversations and automatic Copilot re-review. UI evidence is point-in-time only, not an authorization token.

[#69](https://github.com/Sander-HST/torque-tend/issues/69) is a new A0 backlog issue with no assignee, no native prerequisites expected and exactly one allowed path: `docs/user-guide.md`. This governance PR proposes the exact issue title/body SHA-256, path, risk and empty prerequisite set in policy.json; owner review and manual merge attest the scope and absence of prerequisites. It does not mark the issue ready. Do not change issue text without reviewing the hash again. The checked-in fixture is a historical issue snapshot; all API responses, readiness, reviewer identity and check/merge evidence used by its tests are synthetic. It cannot authorize or perform writes. The real policy remains dry-run, trusted reviewers remain empty, and no new permission or writer is installed.

### Full ruleset evidence without privileged workflow tokens

GitHub [returns bypass_actors only to callers with write access to the ruleset](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset). The read-only hosted workflow correctly denies when this field is absent. Do not supply an admin PAT or elevate Actions permissions, infer an empty list from missing JSON, or accept a stale screenshot/export as machine authorization.

After this PR has been reviewed and manually merged, the owner can use an existing authenticated local GitHub CLI session (not a token supplied to Actions). From a clean, trusted local main checkout current with GitHub:

```sh
git switch main
git pull --ff-only
gh auth status
python3 -B .github/phase5/local_rehearsal.py
```

The local adapter rejects hosted execution, environment tokens, non-main/dirty checkouts and other logins. Its GitHub requests target github.com; it reads the full ruleset twice via the existing audit, checks the candidate and latest main SHA, rechecks the local checkout and emits only a proposal. If the owner session cannot see bypass_actors, stop. Do not create a credential for this test without separate approval. This is a safe live test path, not an unattended production solution; a future writer needs verifiable live evidence at decision time with no privileged token in untrusted jobs. If GitHub cannot supply it to a suitably isolated actor without unacceptable privileges, retain manual merge/dispatch.

First run with the actual backlog issue and expect no candidate. After the owner separately confirms scope/readiness, replace agent:backlog with agent:ready (do not assign anyone); close or merge the governance PR first so the open-PR slot is free. Re-run local rehearsal. Expected result is one dispatch proposal for #69, with write_performed false and credit enforcement unverified. If other work occupies the slot, metadata/dependencies drift, or the ruleset cannot be verified, deny. To exercise a real merge proposal later, the owner can explicitly assign #69 manually and request a PR containing only the allowed file; run the same read-only verification once independent approval is established. Do not assign or merge as part of this PR.

### Solo-developer independent review (proposal only)

GitHub documents two distinct switches for Copilot [approval configuration](https://docs.github.com/en/copilot/how-tos/copilot-on-github/set-up-copilot/configure-code-review): submitting an approving review, and counting such approval toward native merge requirements. The file-glob limit applies to counting, not submitting. Normal COMMENTED reviews and approval assessments do not count as actual APPROVED reviews.

1. With separate owner permission, verify the available repository controls, then enable submitting Copilot approving reviews for a bounded rehearsal only. Keep native counting off initially; the policy checks actual review records itself. If later counting is proposed, configure the exact literal file `docs/user-guide.md` before enabling it (never a blank list or broad docs glob). Validate both a matching and mixed-file PR; do not raise required approvals globally in the solo repository, which would block manual A2 work.
2. On the pilot PR, confirm from actual REST review records that the reviewer is the official distinct Copilot code-review identity, including numeric immutable GitHub user ID/type and GitHub App provenance where observable; it must not be the PR author or implementation agent. Record its current login and ID only after verification. Require APPROVED at the exact head SHA, all review threads resolved, successful expected GitHub Actions checks and no outstanding changes requested. A comment or self-approved agent is insufficient; a new commit invalidates approval. Never trust a guessed Copilot login or automatically add it from a review.
3. Propose a separate human-reviewed gate update to pin the verified reviewer identity using immutable ID as well as login, enforce the reviewed path and approval evidence; keep trusted_reviewers empty until that review and explicit consent. If native approvals are unavailable, cannot be attributed independently or conflict with owner-only A2 handling, keep manual review/merge. No faux approver account or bot approval generated by the implementation agent.
4. Approval alone never authorizes merges. A0 scope and policy still apply, A1 needs the owner's exact-head approval, A2 remains manual. Keep the existing ruleset unchanged. Auto-merge, dispatch, spend controls and any write adapter remain separate activation decisions. Require rechecks, race handling and an owner kill switch before any unattended write.

No security settings were modified by this proposal. No quota changes or live assignments/merges are authorized.
