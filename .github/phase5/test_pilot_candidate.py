"""Rehearse the real issue snapshot with strictly synthetic API/reviewer evidence."""
import copy
import json
from pathlib import Path
import unittest

from audit import run
from executor import rehearse, simulated_merge
from gate import digest
import test_gate

ROOT = Path(__file__).parent
BASE = test_gate.BASE
SHA = test_gate.SHA
N = 69


class FixtureAPI:
    def __init__(self):
        sample = test_gate.GateTests()
        sample.setUp()
        self.issue = json.loads((ROOT / "pilot-69-fixture.json").read_text())
        self.rules = sample.rules
        self.pr = sample.pr
        self.graph_data = sample.graph
        self.graph_data["closingIssuesReferences"]["nodes"][0]["number"] = N
        self.files = [{"filename": "docs/user-guide.md", "status": "added",
                       "additions": 30, "deletions": 0}]
        self.checks = sample.checks
        self.reviews = sample.reviews
        self.prs = []
        self.dependencies = []

    def get(self, suffix, paginate=False):
        if suffix == "":
            return {"full_name": test_gate.REPO, "default_branch": "main"}
        if suffix == "branches/main":
            return {"commit": {"sha": BASE}}
        if suffix == "rulesets/30688491":
            return copy.deepcopy(self.rules)
        if suffix.startswith("issues?"):
            return [copy.deepcopy(self.issue)]
        if suffix.startswith("pulls?"):
            return copy.deepcopy(self.prs)
        if suffix == "issues/69/dependencies/blocked_by?per_page=100":
            return copy.deepcopy(self.dependencies)
        if suffix == "pulls/100":
            return copy.deepcopy(self.pr)
        if suffix == "pulls/100/files?per_page=100":
            return copy.deepcopy(self.files)
        if suffix == "pulls/100/reviews?per_page=100":
            return copy.deepcopy(self.reviews)
        if suffix == f"commits/{SHA}/check-runs?filter=latest&per_page=100":
            return {"total_count": len(self.checks), "check_runs": copy.deepcopy(self.checks)}
        raise AssertionError(f"unexpected synthetic API read {suffix}")

    def graph(self, number):
        assert number == 100
        return copy.deepcopy(self.graph_data)


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.api = FixtureAPI()
        self.policy = json.loads((ROOT / "policy.json").read_text())

    def ready(self):
        # Synthetic readiness only. Never edit real issue labels.
        self.api.issue["labels"] = test_gate.lab("risk:a0", "agent:ready")

    def test_real_scope_and_backlog_denied(self):
        entry = self.policy["approved_issues"][str(N)]
        self.assertEqual(entry["title"], self.api.issue["title"])
        self.assertEqual(entry["body_sha256"], digest(self.api.issue["body"]))
        self.assertEqual(entry["prerequisites"], {})
        self.assertEqual(self.policy["trusted_reviewers"], [])
        self.assertFalse(run(self.api, self.policy)["dispatch"][0]["eligible"])

    def test_positive_dispatch_simulation(self):
        self.ready()
        decision = rehearse(self.api, self.policy, BASE)
        self.assertEqual(decision["candidate"], {"action": "dispatch", "issue": N})
        self.assertIs(decision["write_performed"], False)

    def test_positive_merge_simulation_and_independence(self):
        self.ready()
        self.api.prs = [self.api.pr]
        self.assertFalse(run(self.api, self.policy)["merge"][0]["eligible"])
        # Fictional reviewer injected in-memory only, not a trusted GitHub actor.
        self.policy["trusted_reviewers"] = ["trusted-reviewer"]
        decision = rehearse(self.api, self.policy, BASE)
        self.assertEqual(decision["candidate"], {"action": "merge", "pr": 100, "head": SHA})
        self.assertIs(decision["write_performed"], False)
        calls = []
        def fake_writer(path, payload):
            calls.append((path, payload))
            return {"merged": True, "sha": BASE}
        self.assertEqual(simulated_merge(decision, fake_writer), BASE)
        self.assertEqual(calls, [(f"repos/{test_gate.REPO}/pulls/100/merge",
                                  {"sha": SHA, "merge_method": "merge"})])
        self.api.reviews[0]["state"] = "COMMENTED"
        self.assertFalse(run(self.api, self.policy)["merge"][0]["eligible"])
        self.api.reviews[0]["state"] = "APPROVED"
        self.api.reviews[0]["commit_id"] = BASE
        self.assertFalse(run(self.api, self.policy)["merge"][0]["eligible"])

    def test_missing_ruleset_bypass_and_drift_deny(self):
        self.ready()
        del self.api.rules["bypass_actors"]
        with self.assertRaises(ValueError):
            rehearse(self.api, self.policy, BASE)
        self.api.rules["bypass_actors"] = []
        self.api.issue["body"] += "\nchanged"
        self.assertEqual(rehearse(self.api, self.policy, BASE)["candidate"], {"action": "none"})


if __name__ == "__main__":
    unittest.main()
