#!/usr/bin/env python3
"""Read-only GitHub audit; print decisions, never write, merge or assign."""
import argparse
import json
from pathlib import Path
import subprocess

from gate import dispatch_decision, merge_decision, rules_ok

POLICY = Path(__file__).with_name("policy.json")
QUERY = """query($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) {
    pullRequest(number:$number) {
      headRefOid mergeStateStatus
      closingIssuesReferences(first:100) {
        pageInfo { hasNextPage } nodes { number repository { nameWithOwner } }
      }
      reviewThreads(first:100) { pageInfo { hasNextPage } nodes { isResolved } }
    }
  }
}"""


class GitHub:
    def __init__(self, repo):
        self.repo = repo

    def get(self, suffix, paginate=False):
        args = ["gh", "api", "--hostname", "github.com", "-X", "GET", "-H", "Accept: application/vnd.github+json",
                "-H", "X-GitHub-Api-Version: 2026-03-10", f"repos/{self.repo}" + ("/" + suffix if suffix else "")]
        if paginate:
            args += ["--paginate"]
        response = subprocess.run(args, capture_output=True, text=True, check=True, timeout=90)
        if not paginate:
            return json.loads(response.stdout)
        # gh versions may emit successive JSON arrays.
        decoder = json.JSONDecoder()
        remaining = response.stdout.strip()
        result = []
        while remaining:
            page, end = decoder.raw_decode(remaining)
            if not isinstance(page, list):
                raise ValueError("unexpected paginated result")
            result.extend(page)
            remaining = remaining[end:].strip()
        return result

    def graph(self, number):
        owner, name = self.repo.split("/")
        response = subprocess.run(["gh", "api", "--hostname", "github.com", "graphql", "-f", "query=" + QUERY,
                                   "-f", "owner=" + owner, "-f", "name=" + name,
                                   "-F", f"number={number}"], capture_output=True,
                                  text=True, check=True, timeout=90)
        data = json.loads(response.stdout)
        if data.get("errors"):
            raise ValueError("incomplete GraphQL evidence")
        return data["data"]["repository"]["pullRequest"]


def owner_approval(comments, owner, sha):
    # Only an unedited, exact owner comment authorizes the current revision.
    # A later revoke or approval for another revision supersedes it.
    commands = [c for c in comments if c["user"]["login"] == owner
                and c.get("author_association") == "OWNER"
                and c["body"].strip().startswith("/phase5 ")]
    if not commands:
        return None
    latest = max(commands, key=lambda c: (c["created_at"], c["id"]))
    if (latest["created_at"] == latest["updated_at"]
            and latest["body"].strip() == f"/phase5 approve {sha}"):
        return sha
    return None


def run(api, policy):
    if (policy["mode"] != "dry-run" or policy["repository"] != "Sander-HST/torque-tend"
            or policy["base"] != "main" or policy["max_active"] != 1):
        raise ValueError("pilot invariant violated")
    repo = api.get("")
    if repo["full_name"] != policy["repository"] or repo["default_branch"] != policy["base"]:
        raise ValueError("repository identity mismatch")
    initial_main = api.get("branches/main")["commit"]["sha"]
    rules = api.get(f"rulesets/{policy['ruleset_id']}")
    issues = [i for i in api.get("issues?state=open&per_page=100", True) if not i.get("pull_request")]
    prs = api.get("pulls?state=open&per_page=100", True)
    manifest = policy["approved_issues"]
    results = {"mode": "dry-run", "base_sha": initial_main,
               "rules_verified": rules_ok(rules, policy), "merge": [], "dispatch": []}
    by_num = {i["number"]: i for i in issues}
    cache = {}

    def evidence(n):
        if n not in cache:
            issue = by_num[n]
            entry = manifest[str(n)]
            deps = api.get(f"issues/{n}/dependencies/blocked_by?per_page=100", True)
            proofs = {}
            for d, p in entry["prerequisites"].items():
                proof = api.get(f"pulls/{p}")
                links = api.graph(p)["closingIssuesReferences"]
                if not links["pageInfo"]["hasNextPage"] and any(
                    x["number"] == int(d) and x["repository"]["nameWithOwner"] == policy["repository"]
                    for x in links["nodes"]
                ):
                    proof["verified_closing_issue"] = int(d)
                if proof.get("merge_commit_sha"):
                    comparison = api.get(f"compare/{proof['merge_commit_sha']}...{initial_main}?per_page=1")
                    proof["merged_into_current_main"] = comparison["status"] in {"ahead", "identical"}
                proofs[d] = proof
            cache[n] = (issue, entry, deps, proofs)
        return cache[n]

    for n in sorted(by_num):
        reasons = ["issue absent from maintainer-approved policy"]
        if str(n) in manifest:
            issue, entry, deps, proofs = evidence(n)
            reasons = dispatch_decision(issue, entry, deps, proofs, issues, prs, policy)
            if not results["rules_verified"]:
                reasons.append("required ruleset not verified")
        results["dispatch"].append({"issue": n, "eligible": not reasons, "reasons": reasons})

    # Select at most one eligible dispatch deterministically; all others wait.
    selected = False
    for x in results["dispatch"]:
        if x["eligible"]:
            if selected:
                x.update(eligible=False, reasons=["one dispatch slot reserved by earlier issue"])
            selected = True

    for p in prs:
        n = p["number"]
        pr = api.get(f"pulls/{n}")
        sha = pr["head"]["sha"]
        reasons = ["draft or no approved closing issue"]
        if not pr["draft"] and manifest:
            graph = api.graph(n)
            refs = graph["closingIssuesReferences"]["nodes"]
            if len(refs) == 1 and str(refs[0]["number"]) in manifest and refs[0]["number"] in by_num:
                issue, entry, deps, proofs = evidence(refs[0]["number"])
                files = api.get(f"pulls/{n}/files?per_page=100", True)
                reviews = api.get(f"pulls/{n}/reviews?per_page=100", True)
                check_data = api.get(f"commits/{sha}/check-runs?filter=latest&per_page=100")
                checks = check_data["check_runs"]
                if check_data["total_count"] != len(checks):
                    raise ValueError("incomplete check run list")
                comments = api.get(f"issues/{n}/comments?per_page=100", True) if entry["risk"] == "risk:a1" else []
                approved_sha = owner_approval(comments, policy["maintainer"], sha)
                reasons = merge_decision(pr, entry, issue, deps, proofs, files, checks,
                                         reviews, graph, rules, initial_main, policy, approved_sha)
        results["merge"].append({"pr": n, "head": sha, "eligible": not reasons, "reasons": reasons})
    if api.get("branches/main")["commit"]["sha"] != initial_main:
        raise ValueError("main changed during audit; discard decisions")
    for candidate in results["merge"]:
        if candidate["eligible"] and api.get(f"pulls/{candidate['pr']}")["head"]["sha"] != candidate["head"]:
            candidate["eligible"] = False
            candidate["reasons"].append("head changed during audit")
    # Never use the output as a write credential or reusable approval.
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    policy = json.loads(POLICY.read_text())
    try:
        results = run(GitHub(policy["repository"]), policy)
        print(json.dumps(results, indent=2))
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        # Do not log server responses/credentials or partial eligible decisions.
        print(json.dumps({"mode": "dry-run", "eligible": False, "error": type(exc).__name__}))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
