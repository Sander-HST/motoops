"""Owner-operated read-only rehearsal using an existing local GitHub CLI session."""
import json
import os
from pathlib import Path
import subprocess

from audit import GitHub, POLICY
from executor import REPO, rehearse, valid_sha

ROOT = Path(__file__).resolve().parents[2]


def output(args):
    return subprocess.run(args, cwd=ROOT, capture_output=True, text=True,
                          check=True, timeout=90).stdout.strip()


def verify_context():
    # Keep privileged ruleset visibility outside Actions and out of environment tokens.
    if any(os.environ.get(key) for key in ("GITHUB_ACTIONS", "GH_TOKEN", "GITHUB_TOKEN")):
        raise ValueError("use an existing local owner gh session; no workflow/environment token")
    if Path(output(["git", "rev-parse", "--show-toplevel"])).resolve() != ROOT:
        raise ValueError("not a repository root checkout")
    if output(["git", "branch", "--show-current"]) != "main":
        raise ValueError("checkout protected main")
    if output(["git", "status", "--porcelain", "--untracked-files=all"]):
        raise ValueError("checkout is not clean")
    sha = output(["git", "rev-parse", "HEAD"])
    if not valid_sha(sha):
        raise ValueError("invalid checkout SHA")
    if output(["gh", "api", "--hostname", "github.com", "-X", "GET", "user", "--jq", ".login"]) != "Sander-HST":
        raise ValueError("owner CLI session required")
    # rehearse() rechecks remotely that both audits and checkout SHA agree.
    return sha


def main():
    try:
        sha = verify_context()
        result = rehearse(GitHub(REPO), json.loads(POLICY.read_text()), sha)
        if verify_context() != sha:
            raise ValueError("local checkout changed during rehearsal")
        print(json.dumps(result, indent=2))
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        # Do not print API output, credentials, or partial eligibility.
        result = {"mode": "rehearsal", "write_performed": False, "error": type(exc).__name__}
        if type(exc) is ValueError:
            result["message"] = str(exc)
        print(json.dumps(result))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
