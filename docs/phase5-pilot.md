# Phase 5 — Torque Tend dry-run pilot

**Status: proposed, audit only.** This PR does not override AGENTS.md or authorize merges, agent assignment, deployment, credentials, or security-setting changes. The existing required checks and human merge process remain authoritative. No production or application changes are included.

## Native-first approach

Keep the existing GitHub ruleset (main, no bypass, required GitHub Actions `quality` and `codeql`, up-to-date branch, resolved conversations) and Copilot Code Review / Agent Merge. Agent Merge repairs PRs; it is not an approval or a merge. GitHub native auto-merge is currently disabled. A green build by itself is insufficient: the independent review can still be pending, and Copilot's ordinary comment review is not an approving review.

The pilot deliberately ships **no merge or assignment write executor**. The deterministic policy engine is a necessary gate for a future executor, not a required check enforced by the current ruleset or a claim that automatic merges already work. The workflow tests the engine on a PR; a maintainer may manually run the live audit from protected main after merging this governance PR. The Actions token is read-only, no secrets, no pull_request_target, no schedules, no merge/issue-closed/label event trigger. The workflow does not execute PR code in a privileged context. Do not copy a PR-controlled implementation into a privileged workflow.

## Decision contract

The reviewed policy file `.github/phase5/policy.json` must be read from protected main. Initially its approved issue and reviewer allowlists are empty. To qualify, a future reviewed policy entry must pin the issue number, exact title, SHA-256 of current body (UTF-8; empty body hashes as empty string), risk, allowed paths (exact paths, not globs), native prerequisite issue-to-merged-PR mapping, and explicit maintainer attestation of prerequisite acceptance evidence. Prerequisites must belong to this repository; missing or foreign repository identity fails closed. The `agent:ready` label is separately required; never upgrade risk or readiness automatically. Closed issues that lack evidence, unplanned closure and changed native dependencies fail closed. Verify the prerequisite PR merged into main, linked the issue, and its merge commit is in the current main history. Changes to trusted policy itself always require human merge.

Example schema (fictional IDs; **not** pre-approved):

```json
{
  "99": {
    "title": "Example approved task",
    "body_sha256": "<64 hex digest from exact body>",
    "risk": "risk:a0",
    "allowed_paths": ["docs/user-guide.md"],
    "prerequisites": { "7": 71 },
    "acceptance_attested": true
  }
}
```

- **A0:** In this initial pilot, only exact reviewed Markdown documentation paths outside protected/security/governance docs. No deletes or renames. No blanket authorization.
- **A1:** Exact reviewed frontend/documentation files, independent approval on current SHA plus an unedited PR comment `/phase5 approve <head-sha>` by Sander-HST (OWNER); a later `/phase5 revoke` cancels it.
- **A2 / missing / conflicting:** Never auto-merge or dispatch. Human handling; security, authentication/authorization, tenancy, IAM, secrets, migrations, deployment, shared contracts, dependency/toolchain and policy changes remain human-only.

A0 and A1 additionally require at most 20 changed files / 500 changed lines, same-repo ready PR targeting main, exactly one verified closing issue, active expected ruleset, clean/current base, required checks from GitHub Actions app ID 15368 on the exact head SHA with success (not skipped or neutral), complete resolved review threads, latest independent approving review from an explicitly trusted reviewer, no outstanding changes requested. Copilot is **not** trusted by default. Its auto-approval is not enabled. A future approver must be explicitly verified and configured with separate consent. The reviewer's identity must differ from the PR author; latest revision must be approved. A1 owner comment does not substitute for independent review. Missing, truncated, stale or failed API evidence means deny; do not infer acceptance from comments or from a label.

Dispatch considers only open, unassigned, approved A0/A1 issues with live exact dependency set and evidence, no tracking, duplicate, human-needed or blocked flags. At most one candidate is proposed in ascending issue number; any open PR including draft or any assigned non-tracking issue consumes the pilot slot. This is intentionally conservative pending evidence of safe parallelism. `#48` is a tracker; `#50` is an open draft and will hold the slot. Neither is closed by this change. `#28` and `#30` look duplicated; human disposition remains required. No new issue is opened by the audit.

## Running and activation

```sh
python3 -m unittest discover -s .github/phase5 -p 'test_*.py' -v
# With a maintainer gh session authorized to read ruleset bypass actors:
python3 .github/phase5/audit.py
python3 .github/phase5/repair_metadata.py
```

The audit emits candidate decisions and reasons, not commands. It rechecks main and then eligible candidate heads in a final pass. These sequential reads are not an atomic snapshot; any evidence may change afterward. Repository API calls are GET plus a read-only GraphQL query. Failures do not emit partial eligibility. Run from a trusted checkout of protected main only; output is not an authorization token.

The manually dispatched Actions audit uses a read-only token. GitHub only returns `bypass_actors` to callers with write access to the ruleset, so the hosted audit cannot verify the ruleset and must deny all candidates when that field is omitted. Do not increase workflow permissions or supply a privileged token. For full verification, an authorized maintainer may run the same read-only CLI audit locally from trusted main with an existing session able to read bypass actors; if the field is absent or not empty, verification still fails closed. See [GitHub's ruleset API](https://docs.github.com/rest/repos/rules#get-a-repository-ruleset).

The limited metadata manifest covers new #63 and #64 (backlog/A2; no readiness), native explicit dependencies #63→#11/#53/#54 and #64→#7/#51/#52/#54, and #55→#63 (explicit prerequisite from #63). Do not convert conditional W04 production maintenance gating into a blanket W04 dependency: local work is allowed. I02 contract coordination is not a hard prerequisite for #63. Do not rerun the historical phase 1 inventory. An authorized maintainer can apply only the reviewed additions with `python3 .github/phase5/repair_metadata.py --apply`; the helper defaults dry-run and verifies idempotence. It is not invoked by a workflow.

Separate activation review must:

1. Merge this PR manually, run the maintainer CLI audit from trusted main, review its evidence, exercise a positive candidate and negative fixture cases and check API pagination and reviewer identity in live GitHub. Verify rule/check identifiers, compare behavior, reviewer/issue linkage and absence of unexpected permissions. The hosted read-only audit cannot substitute for bypass-actor verification.
2. Select bounded pilot issue(s), explicitly maintain approved scope and reviewer allowlist. For a native Copilot approval policy, verify path controls and independent review evidence before enabling it. Approval and auto-merge settings are still off; confirm before changing them.
3. Propose a separate privileged executor PR and review it. Never set native auto-merge early: a new push may invalidate evidence. Re-read all guards and head/base immediately before a SHA-bound merge operation with GitHub's normal rules enforced; no bypass, no arbitrary ref or shell injection from issue/PR contents. Review whether a native merge queue or additional enforced gate is possible. External writers and TOCTOU must be considered; use conservative one-run concurrency, idempotency, exact SHA, and fail closed. Do not make the eligibility check required for all PRs (that would block manual A2 merges).
4. Prefer native Copilot shared automation for a maintainer-authorized `agent:ready` event (or a successful merged-PR dependency scan) only if its tools and identity can enforce the same eligibility gates; use no unrestricted story runner, no PAT in untrusted jobs. If the interface cannot enforce one slot and read-only evidence / bounded writes, keep assignment manual pending an explicitly approved executor. GitHub API assignment requires a user token; do not add one in this PR. No assignment even after an issue closes without approved readiness and merged evidence.
5. Dry-run the final executor on a test PR, confirm explicit activation, provide kill switch and audit records for each decision. Keep live AWS changes and A2 decisions out of automation. Revert any automation if a check cannot be verified.

Proposed Copilot shared automation limits: 100 AI credits per run, 300/day, 1500/week, 5000/month. These are configuration proposals, not applied billing controls and not a cap on all Copilot sessions or Agent Merge. Each run must be bounded by the native per-run limit; daily/weekly/monthly stop new runs, not an already running session. Verify actual plan/UI availability before enabling. Review spend after ten successful PRs; no billing change in this pilot.

Official references:

- [GitHub auto-merge](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-auto-merge-for-pull-requests-in-your-repository)
- [Agent Merge policies](https://docs.github.com/en/copilot/how-tos/copilot-on-github/set-up-copilot/configure-agent-merge)
- [Copilot cloud agent API](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api)
- [Copilot cloud automations and credit limits](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/create-automations)
