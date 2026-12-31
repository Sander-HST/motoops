#!/usr/bin/env python3
"""One-shot reviewed metadata repair. Default read-only. No dispatch/merge."""
import argparse
import json
from pathlib import Path
import subprocess

from audit import GitHub
from gate import labels, RISKS, BLOCK

MANIFEST = Path(__file__).with_name("metadata-repair.json")


def plan(api, manifest):
    if manifest["repository"] != "Sander-HST/torque-tend":
        raise ValueError("unexpected repository")
    issues = {}
    for number, title in manifest["titles"].items():
        issue = api.get(f"issues/{number}")
        if issue.get("pull_request") or issue["title"] != title:
            raise ValueError(f"#{number}: changed identity")
        issues[number] = issue
    changes = []
    for number, wanted in manifest["add_labels"].items():
        seen = labels(issues[number])
        if (issues[number]["state"] != "open" or seen & (BLOCK | {"agent:ready"})
                or seen & RISKS - set(wanted)):
            raise ValueError(f"#{number}: metadata changed; review again")
        missing = sorted(set(wanted) - seen)
        if missing:
            changes.append((f"issues/{number}/labels", {"labels": missing}))
    for number, deps in manifest["add_blocked_by"].items():
        if issues[number]["state"] != "open":
            raise ValueError(f"#{number}: no longer open")
        endpoint = f"issues/{number}/dependencies/blocked_by"
        existing = {x["id"] for x in api.get(endpoint + "?per_page=100", True)}
        for dep in deps:
            if issues[str(dep)]["id"] not in existing:
                changes.append((endpoint, {"issue_id": issues[str(dep)]["id"]}))
    return changes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Apply only the audited labels and native links")
    args = parser.parse_args()
    manifest = json.loads(MANIFEST.read_text())
    api = GitHub(manifest["repository"])
    try:
        changes = plan(api, manifest)
        print(json.dumps({"mode": "metadata-only" if args.apply else "dry-run", "changes": changes}, indent=2))
        if not args.apply:
            return 0
        for endpoint, body in changes:
            subprocess.run(
                ["gh", "api", "-X", "POST", "-H", "Accept: application/vnd.github+json",
                 "-H", "X-GitHub-Api-Version: 2026-03-10",
                 f"repos/{manifest['repository']}/{endpoint}", "--input", "-"],
                input=json.dumps(body), capture_output=True, text=True, check=True, timeout=90)
        if plan(api, manifest):
            raise ValueError("metadata reconciliation incomplete")
    except (KeyError, ValueError, OSError, subprocess.SubprocessError) as exc:
        print(f"Stopped: {type(exc).__name__}; inspect live metadata before retrying.")
        return 1
    print("Verified metadata repair; no issue states, assignees or merges changed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
