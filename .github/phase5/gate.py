"""Read-only, fail-closed phase 5 decision engine. No merge or dispatch executor."""
import hashlib
import re
from pathlib import PurePosixPath

BLOCK = {"agent:blocked", "agent:needs-human", "agent:tracking", "duplicate"}
RISKS = {"risk:a0", "risk:a1", "risk:a2"}
SENSITIVE = re.compile(
    r"(^|[/. _-])(auth|authentication|authorization|cognito|iam|secrets?|security|migrations?|"
    r"deploy|deployment|terraform|infra(?:structure)?|release|billing|credentials?|oidc|"
    r"workflow|policy|agent|database|data-api|mutation|idempotency|reconciliation)([/. _-]|$)",
    re.I,
)
PROTECTED_PREFIX = (".", "infra/", "infrastructure/", "apps/api/", "packages/", "scripts/")
PROTECTED_FILES = {"agents.md", "readme.md", "package.json", "pnpm-lock.yaml",
                   "pnpm-workspace.yaml", "tsconfig.json"}
PROTECTED_PATHS = {"docs/architecture.md", "docs/aws-hosting.md", "docs/aurora-validation.md",
                   "docs/agent-delivery.md", "docs/local-development.md", "docs/phase5-pilot.md",
                   "apps/web/vite.config.ts", "apps/web/src/graphql/client.ts",
                   "apps/web/src/graphql/generated.ts", "apps/web/src/graphql/operations.ts",
                   "apps/web/src/router.tsx"}
TOOL_CONFIG = re.compile(r"(^|[._-])config([._-]|$)", re.I)


def labels(issue):
    return {item["name"] for item in issue["labels"]}


def digest(body):
    return hashlib.sha256((body or "").encode("utf-8")).hexdigest()


def safe_path(path, risk):
    # Reject normalization tricks, hidden/control files, security and production paths.
    if not isinstance(path, str) or not path or "\\" in path:
        return False
    if str(PurePosixPath(path)) != path or any(
            not part or part.startswith(".") for part in path.split("/")):
        return False
    p = path.lower()
    if any(ord(c) < 32 or ord(c) > 126 for c in path):
        return False
    if (p.startswith(PROTECTED_PREFIX) or PurePosixPath(p).name in PROTECTED_FILES
            or TOOL_CONFIG.search(PurePosixPath(p).name)
            or p in PROTECTED_PATHS or p.startswith("docs/phase5-") or SENSITIVE.search(p)
            or not p.endswith((".md", ".ts", ".tsx", ".css", ".scss"))):
        return False
    if risk == "risk:a0":
        return p.startswith("docs/") and p.endswith(".md")
    return p.startswith(("docs/", "apps/web/"))


def rules_ok(rules, policy):
    if (rules["id"] != policy["ruleset_id"] or rules["enforcement"] != "active"
            or rules["target"] != "branch" or rules.get("bypass_actors") != []
            or rules.get("conditions", {}).get("ref_name") !=
            {"include": ["refs/heads/" + policy["base"]], "exclude": []}):
        return False
    r = {x["type"]: x.get("parameters", {}) for x in rules["rules"]}
    checks = r.get("required_status_checks", {})
    return (
        {"deletion", "non_fast_forward", "pull_request",
         "copilot_code_review", "required_status_checks"} <= r.keys()
        and r["pull_request"].get("required_review_thread_resolution") is True
        and r["copilot_code_review"].get("review_on_push") is True
        and checks.get("strict_required_status_checks_policy") is True
        and {c["context"]: c.get("integration_id")
             for c in checks.get("required_status_checks", [])} == policy["required_checks"]
    )


def readiness(issue, entry, deps, proofs, policy):
    reasons = []
    tag = labels(issue)
    risk = tag & RISKS
    if issue["state"] != "open" or issue.get("pull_request"):
        reasons.append("not an open issue")
    if len(risk) != 1 or risk != {entry.get("risk")} or "risk:a2" in risk:
        reasons.append("risk unclassified, contradictory or human-only")
    if "agent:ready" not in tag or tag & BLOCK or "agent:backlog" in tag:
        reasons.append("no unambiguous maintainer readiness")
    if (entry.get("title") != issue["title"] or entry.get("body_sha256") != digest(issue["body"])):
        reasons.append("issue scope differs from trusted policy")
    expected = entry.get("prerequisites")
    if (not isinstance(expected, dict) or len(deps) != len(expected)
            or any(d.get("repository_url") != f"https://api.github.com/repos/{policy['repository']}"
                   for d in deps)
            or set(map(str, (d["number"] for d in deps))) != set(expected)):
        reasons.append("native dependency set differs from reviewed prerequisites")
    else:
        for dep in deps:
            n = str(dep["number"])
            proof = proofs.get(n, {})
            if (dep["state"] != "closed" or dep.get("state_reason") != "completed"
                    or proof.get("number") != expected[n]
                    or proof.get("merged") is not True
                    or proof.get("base", {}).get("ref") != policy["base"]
                    or proof.get("base", {}).get("repo", {}).get("full_name") != policy["repository"]
                    or not proof.get("merge_commit_sha")
                    or proof.get("verified_closing_issue") != dep["number"]
                    or proof.get("merged_into_current_main") is not True):
                reasons.append(f"prerequisite #{n}: no verified completion and merged PR")
    paths = entry.get("allowed_paths")
    if (not isinstance(paths, list) or not paths or len(paths) != len(set(paths))
            or not all(safe_path(p, entry.get("risk")) for p in paths)):
        reasons.append("unsafe or missing reviewed file scope")
    # Inclusion in protected policy is the explicit maintainer attestation of
    # prerequisite acceptance evidence, not a conclusion inferred from issue state.
    if entry.get("acceptance_attested") is not True:
        reasons.append("maintainer acceptance evidence not attested")
    return reasons


def merge_decision(pr, entry, issue, deps, proofs, files, checks, reviews,
                   graph, rules, main_sha, policy, owner_approved_sha=None):
    reasons = readiness(issue, entry, deps, proofs, policy)
    sha = pr["head"]["sha"]
    if not rules_ok(rules, policy):
        reasons.append("required ruleset not verified")
    if (pr["state"] != "open" or pr["draft"] or pr["base"]["ref"] != policy["base"]
            or pr["base"]["repo"]["full_name"] != policy["repository"]
            or pr["head"]["repo"]["full_name"] != policy["repository"]
            or pr["base"]["sha"] != main_sha or pr.get("mergeable") is not True
            or graph["mergeStateStatus"] != "CLEAN" or graph["headRefOid"] != sha):
        reasons.append("draft, fork, stale base or non-clean merge state")
    links = graph["closingIssuesReferences"]
    if (links["pageInfo"]["hasNextPage"] or len(links["nodes"]) != 1
            or links["nodes"][0]["number"] != issue["number"]
            or links["nodes"][0]["repository"]["nameWithOwner"] != policy["repository"]):
        reasons.append("not exactly one verified closing issue")
    threads = graph["reviewThreads"]
    if threads["pageInfo"]["hasNextPage"] or any(t["isResolved"] is not True for t in threads["nodes"]):
        reasons.append("unresolved or incomplete review threads")
    if (not files or len(files) != pr["changed_files"] or len(files) > 20
            or sum(f["additions"] + f["deletions"] for f in files) > 500):
        reasons.append("missing or oversized file diff")
    for f in files:
        if (f["status"] not in {"added", "modified"} or f.get("previous_filename")
                or f["filename"] not in entry.get("allowed_paths", [])
                or not safe_path(f["filename"], entry.get("risk"))):
            reasons.append("out-of-scope or protected file change")
            break
    for name, app in policy["required_checks"].items():
        matches = [c for c in checks if c["name"] == name]
        if (len(matches) != 1 or matches[0].get("head_sha") != sha
                or matches[0].get("status") != "completed"
                or matches[0].get("conclusion") != "success"
                or matches[0].get("app", {}).get("id") != app):
            reasons.append(f"required check {name} not verified on latest SHA")
    # Latest substantive review per actor; no self approval or stale approval.
    latest = {}
    for review in sorted(reviews, key=lambda x: (x.get("submitted_at") or "", x["id"])):
        if review["state"] in {"APPROVED", "CHANGES_REQUESTED", "DISMISSED"}:
            latest[review["user"]["login"]] = review
    if any(r["state"] == "CHANGES_REQUESTED" for r in latest.values()):
        reasons.append("outstanding changes requested")
    if not any(login in policy["trusted_reviewers"] and login != pr["user"]["login"]
               and r["state"] == "APPROVED" and r["commit_id"] == sha
               for login, r in latest.items()):
        reasons.append("no trusted independent approval of latest SHA")
    if entry.get("risk") == "risk:a1" and owner_approved_sha != sha:
        reasons.append("A1 requires owner approval of this exact SHA")
    return sorted(set(reasons))


def dispatch_decision(issue, entry, deps, proofs, open_issues, open_prs, policy):
    reasons = readiness(issue, entry, deps, proofs, policy)
    if issue["assignees"]:
        reasons.append("already assigned")
    # Conservative pilot: even a human PR/draft is an active slot. Count all
    # assigned open implementation issues and PRs, but never assign a tracker.
    assigned = any(i["assignees"] and "agent:tracking" not in labels(i) for i in open_issues)
    if assigned or open_prs:
        reasons.append("active or unresolved work occupies the only pilot slot")
    return sorted(set(reasons))
