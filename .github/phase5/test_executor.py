import copy
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

from executor import choose, main, rehearse, simulated_merge

BASE = "b" * 64
HEAD = "a" * 64
REPO = "Sander-HST/torque-tend"


class FakeAPI:
    def get(self, suffix):
        if suffix != "branches/main":
            raise AssertionError("unexpected API")
        return {"commit": {"sha": BASE}}


class ExecutorTests(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads(Path(__file__).with_name("policy.json").read_text())
        self.result = {"mode": "dry-run", "base_sha": BASE, "rules_verified": True,
                       "merge": [{"pr": 100, "head": HEAD, "eligible": True, "reasons": []}],
                       "dispatch": [{"issue": 99, "eligible": False, "reasons": ["busy"]}]}

    def rehearse(self):
        return rehearse(FakeAPI(), self.policy, BASE, lambda *_: copy.deepcopy(self.result))

    def test_exact_merge_contract_simulated(self):
        decision = self.rehearse()
        self.assertFalse(decision["write_performed"])
        calls = []

        def fake_writer(path, payload):
            calls.append((path, payload))
            return {"merged": True, "sha": HEAD}

        self.assertEqual(simulated_merge(decision, fake_writer), HEAD)
        self.assertEqual(calls, [(f"repos/{REPO}/pulls/100/merge",
                                  {"sha": HEAD, "merge_method": "merge"})])

    def test_no_candidate_no_write(self):
        self.result["merge"][0].update(eligible=False, reasons=["blocked"])
        self.assertEqual(self.rehearse()["candidate"], {"action": "none"})
        with self.assertRaises(ValueError):
            simulated_merge(self.rehearse(), lambda *_: self.fail("unexpected write"))

    def test_dispatch_only_proposal(self):
        self.result["merge"][0].update(eligible=False, reasons=["blocked"])
        self.result["dispatch"][0].update(eligible=True, reasons=[])
        result = self.rehearse()
        self.assertEqual(result["candidate"], {"action": "dispatch", "issue": 99})
        self.assertFalse(result["write_performed"])
        with self.assertRaises(ValueError):
            simulated_merge(result, lambda *_: self.fail("unexpected write"))

    def test_changed_candidate_or_base_stops(self):
        other = copy.deepcopy(self.result)
        other["merge"][0]["head"] = "c" * 64
        results = iter([self.result, other])
        with self.assertRaises(ValueError):
            rehearse(FakeAPI(), self.policy, BASE, lambda *_: next(results))
        with self.assertRaises(ValueError):
            choose(self.result, HEAD)

    def test_rules_and_multiple_candidates_fail_closed(self):
        self.result["rules_verified"] = False
        with self.assertRaises(ValueError):
            self.rehearse()
        self.result["rules_verified"] = True
        self.result["dispatch"][0].update(eligible=True, reasons=[])
        with self.assertRaises(ValueError):
            self.rehearse()

    def test_invalid_budget_or_merge_response(self):
        with self.assertRaises(ValueError):
            simulated_merge(self.rehearse(), lambda *_: {"merged": False})
        self.policy["proposed_automation_credits"]["per_run"] = 101
        with self.assertRaises(ValueError):
            self.rehearse()

    def test_invalid_and_duplicate_candidates(self):
        self.result["merge"][0]["head"] = "not-a-sha"
        with self.assertRaises(ValueError):
            self.rehearse()
        self.result["merge"][0]["head"] = HEAD
        self.result["merge"].append(copy.deepcopy(self.result["merge"][0]))
        with self.assertRaises(ValueError):
            self.rehearse()

    def test_main_reports_validation_errors_without_exposing_subprocess_details(self):
        context = {"GITHUB_SHA": BASE, "GITHUB_REPOSITORY": REPO,
                   "GITHUB_REF": "refs/heads/main", "GITHUB_EVENT_NAME": "workflow_dispatch",
                   "GITHUB_ACTOR": "Sander-HST", "GITHUB_TRIGGERING_ACTOR": "Sander-HST"}
        errors = [ValueError("unverified rules or stale trusted checkout"),
                  ValueError("unexpected pilot scope or proposed budget"),
                  subprocess.CalledProcessError(1, ["gh", "sensitive argument"])]
        for exc in errors:
            with self.subTest(error=type(exc).__name__, detail=str(exc)):
                output = StringIO()
                with patch.dict("os.environ", context, clear=True), \
                        patch("executor.rehearse", side_effect=exc), redirect_stdout(output):
                    self.assertEqual(main(), 1)
                result = json.loads(output.getvalue())
                self.assertEqual(result["error"], type(exc).__name__)
                self.assertFalse(result["write_performed"])
                if type(exc) is ValueError:
                    self.assertEqual(result["message"], str(exc))
                else:
                    self.assertNotIn("sensitive argument", output.getvalue())


if __name__ == "__main__":
    unittest.main()
