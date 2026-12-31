"""Rehearse a single guarded merge or dispatch; no production writes."""
import json
import os
import re
import subprocess

from audit import GitHub, POLICY, run

REPO = "Sander-HST/torque-tend"
LIMITS = {"per_run": 100, "daily": 300, "weekly": 1500, "monthly": 5000}
SHA = re.compile(r"(?:[a-f0-9]{40}|[a-f0-9]{64})\Z")


def valid_sha(value):
    return isinstance(value, str) and SHA.fullmatch(value) is not None


def number(value):
    if type(value) is not int or value < 1:
        raise ValueError("invalid resource number")
    return value


def choose(result, expected_main):
    if (result["mode"] != "dry-run" or result["rules_verified"] is not True
            or not valid_sha(expected_main) or result["base_sha"] != expected_main):
        raise ValueError("unverified rules or stale trusted checkout")
    merges = []
    dispatches = []
    for key, candidates, resource in (("merge", merges, "pr"), ("dispatch", dispatches, "issue")):
        seen = set()
        for row in result[key]:
            n = number(row[resource])
            if n in seen or type(row["eligible"]) is not bool or not isinstance(row["reasons"], list):
                raise ValueError("malformed or duplicate decision")
            seen.add(n)
            if row["eligible"]:
                if row["reasons"]:
                    raise ValueError("contradictory candidate")
                if key == "merge":
                    if not valid_sha(row["head"]):
                        raise ValueError("invalid head")
                    candidates.append({"action": "merge", "pr": n, "head": row["head"]})
                else:
                    candidates.append({"action": "dispatch", "issue": n})
    if len(merges) + len(dispatches) > 1:
        raise ValueError("more than one eligible action; maintainer decision required")
    return (merges + dispatches + [{"action": "none"}])[0]


def rehearse(api, policy, expected_main, audit=run):
    if policy["repository"] != REPO or policy["proposed_automation_credits"] != LIMITS:
        raise ValueError("unexpected pilot scope or proposed budget")
    first = choose(audit(api, policy), expected_main)
    second = choose(audit(api, policy), expected_main)
    if first != second or api.get("branches/main")["commit"]["sha"] != expected_main:
        raise ValueError("decisions changed; fail closed")
    return {"mode": "rehearsal", "base_sha": expected_main, "candidate": second,
            "write_performed": False, "credit_limits": LIMITS,
            "credit_enforcement": "unverified; dispatch is disabled"}


def simulated_merge(decision, writer):
    """Test the exact merge request contract with an injected fake writer only.

    No real writer is provided or called by the workflow. The eventual privileged
    adapter must repeat the complete audit immediately before the REST request.
    """
    if decision["mode"] != "rehearsal" or decision["write_performed"] is not False:
        raise ValueError("not a rehearsal")
    candidate = decision["candidate"]
    if candidate["action"] != "merge" or not valid_sha(candidate["head"]):
        raise ValueError("not a SHA-bound merge candidate")
    n = number(candidate["pr"])
    response = writer(f"repos/{REPO}/pulls/{n}/merge",
                      {"sha": candidate["head"], "merge_method": "merge"})
    if response.get("merged") is not True or not valid_sha(response.get("sha")):
        raise ValueError("merge not confirmed; no retry or dispatch")
    return response["sha"]


def main():
    try:
        # Only a trusted, current owner-triggered main workflow may do a live rehearsal.
        expected = os.environ["GITHUB_SHA"]
        if (os.environ["GITHUB_REPOSITORY"] != REPO
                or os.environ["GITHUB_REF"] != "refs/heads/main"
                or os.environ["GITHUB_EVENT_NAME"] != "workflow_dispatch"
                or os.environ["GITHUB_ACTOR"] != "Sander-HST"
                or os.environ["GITHUB_TRIGGERING_ACTOR"] != "Sander-HST"):
            raise ValueError("untrusted workflow context")
        policy = json.loads(POLICY.read_text())
        result = rehearse(GitHub(REPO), policy, expected)
        print(json.dumps(result, indent=2))
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        error = {"mode": "rehearsal", "write_performed": False,
                 "error": type(exc).__name__}
        if type(exc) is ValueError:
            error["message"] = str(exc)
        print(json.dumps(error))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
