import copy
import json
from pathlib import Path
import unittest

from audit import run, owner_approval
from gate import digest, dispatch_decision, merge_decision, rules_ok, safe_path

ROOT = Path(__file__).parent
REPO = "Sander-HST/torque-tend"
SHA = "a" * 64
BASE = "b" * 64


def lab(*names):
    return [{"name": n} for n in names]


class GateTests(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads((ROOT / "policy.json").read_text())
        self.policy["trusted_reviewers"] = ["trusted-reviewer"]
        self.issue = {"number": 99, "title": "Small doc correction", "body": "Correct one typo",
                      "state": "open", "labels": lab("agent:ready", "risk:a0"), "assignees": []}
        self.entry = {"title": self.issue["title"], "body_sha256": digest(self.issue["body"]),
                      "risk": "risk:a0", "allowed_paths": ["docs/user-guide.md"],
                      "prerequisites": {"7": 71}, "acceptance_attested": True}
        self.deps = [{"number": 7, "state": "closed", "state_reason": "completed"}]
        self.proofs = {"7": {"number": 71, "merged": True, "merge_commit_sha": BASE,
                            "verified_closing_issue": 7, "merged_into_current_main": True,
                            "base": {"ref": "main", "repo": {"full_name": REPO}}}}
        self.pr = {"number": 100, "state": "open", "draft": False, "mergeable": True,
                   "changed_files": 1, "user": {"login": "author"},
                   "base": {"ref": "main", "sha": BASE, "repo": {"full_name": REPO}},
                   "head": {"sha": SHA, "repo": {"full_name": REPO}}}
        self.graph = {"headRefOid": SHA, "mergeStateStatus": "CLEAN",
                      "closingIssuesReferences": {"pageInfo": {"hasNextPage": False},
                                                 "nodes": [{"number": 99, "repository": {"nameWithOwner": REPO}}]},
                      "reviewThreads": {"pageInfo": {"hasNextPage": False}, "nodes": [{"isResolved": True}]}}
        self.files = [{"filename": "docs/user-guide.md", "status": "modified",
                       "additions": 2, "deletions": 1}]
        self.checks = [{"name": n, "head_sha": SHA, "status": "completed", "conclusion": "success",
                        "app": {"id": 15368}} for n in ["quality", "codeql"]]
        self.reviews = [{"id": 1, "user": {"login": "trusted-reviewer"}, "state": "APPROVED",
                         "commit_id": SHA, "submitted_at": "2026-12-30T12:00:00Z"}]
        self.rules = {"id": 30688491, "enforcement": "active", "target": "branch", "bypass_actors": [],
                      "conditions": {"ref_name": {"include": ["refs/heads/main"], "exclude": []}},
                      "rules": [{"type": "deletion"}, {"type": "non_fast_forward"},
                                {"type": "pull_request", "parameters": {"required_review_thread_resolution": True}},
                                {"type": "copilot_code_review", "parameters": {"review_on_push": True}},
                                {"type": "required_status_checks", "parameters": {
                                    "strict_required_status_checks_policy": True, "required_status_checks": [
                                        {"context": n, "integration_id": 15368} for n in ["quality", "codeql"]]}}]}

    def merge(self, approval=None):
        return merge_decision(self.pr, self.entry, self.issue, self.deps, self.proofs,
                              self.files, self.checks, self.reviews, self.graph, self.rules, BASE, self.policy, approval)

    def dispatch(self, issues=None, prs=None):
        return dispatch_decision(self.issue, self.entry, self.deps, self.proofs,
                                 issues or [], prs or [], self.policy)

    def test_positive_a0(self):
        self.assertEqual(self.merge(), [])
        self.assertEqual(self.dispatch(), [])

    def test_a1_requires_exact_sha(self):
        self.issue["labels"] = lab("agent:ready", "risk:a1")
        self.entry["risk"] = "risk:a1"
        self.assertTrue(self.merge())
        self.assertEqual(self.merge(SHA), [])
        self.assertTrue(self.merge(BASE))

    def test_a2_and_missing_or_multiple_risk(self):
        for tags in [lab("agent:ready", "risk:a2"), lab("agent:ready"),
                     lab("agent:ready", "risk:a0", "risk:a1")]:
            with self.subTest(tags=tags):
                self.issue["labels"] = tags
                self.assertTrue(self.merge())
                self.assertTrue(self.dispatch())

    def test_readiness_and_scope(self):
        for flag in ["agent:blocked", "agent:tracking", "agent:needs-human", "duplicate", "agent:backlog"]:
            self.issue["labels"] = lab("agent:ready", "risk:a0", flag)
            self.assertTrue(self.dispatch())
        self.issue["labels"] = lab("agent:ready", "risk:a0")
        self.issue["body"] = "changed"
        self.assertTrue(self.merge())
        self.assertTrue(self.dispatch())

    def test_dependency_drift_or_not_completed(self):
        dep = copy.deepcopy(self.deps)
        self.deps = []
        self.assertTrue(self.dispatch())
        self.deps = dep
        self.deps[0]["state"] = "open"
        self.assertTrue(self.dispatch())
        self.deps[0]["state"] = "closed"
        self.deps[0]["state_reason"] = "not_planned"
        self.assertTrue(self.dispatch())

    def test_prerequisite_proof(self):
        for key in ["merged", "merged_into_current_main", "verified_closing_issue"]:
            original = self.proofs["7"][key]
            self.proofs["7"][key] = False
            self.assertTrue(self.dispatch())
            self.proofs["7"][key] = original

    def test_active_slot_and_assignee(self):
        self.assertTrue(self.dispatch(prs=[{"draft": True}]))
        self.assertTrue(self.dispatch(issues=[{"assignees": [{"login": "Copilot"}], "labels": []}]))
        self.issue["assignees"] = [{"login": "Copilot"}]
        self.assertTrue(self.dispatch())

    def test_bad_checks(self):
        for field, value in [("head_sha", BASE), ("conclusion", "skipped"), ("status", "in_progress"),
                             ("app", {"id": 999})]:
            orig = self.checks[0][field]
            self.checks[0][field] = value
            self.assertTrue(self.merge())
            self.checks[0][field] = orig
        self.checks.append(copy.deepcopy(self.checks[0]))
        self.assertTrue(self.merge())

    def test_review_evidence(self):
        self.reviews[0]["commit_id"] = BASE
        self.assertTrue(self.merge())
        self.reviews[0]["commit_id"] = SHA
        self.reviews[0]["user"]["login"] = "author"
        self.policy["trusted_reviewers"].append("author")
        self.assertTrue(self.merge())
        self.reviews[0]["user"]["login"] = "trusted-reviewer"
        self.graph["reviewThreads"]["nodes"][0]["isResolved"] = False
        self.assertTrue(self.merge())
        self.graph["reviewThreads"]["nodes"][0]["isResolved"] = True
        self.graph["reviewThreads"]["pageInfo"]["hasNextPage"] = True
        self.assertTrue(self.merge())

    def test_protected_paths_and_renames(self):
        for p in [".github/workflows/ci.yml", "docs/architecture.md", "docs/auth.md",
                  "docs/../README.md", "docs//guide.md", "apps/api/file.ts",
                  "docs/AGENTS.md", "docs/user-guide.md\\else"]:
            self.assertFalse(safe_path(p, "risk:a0"))
            self.assertFalse(safe_path(p, "risk:a1"))
        self.files[0]["status"] = "renamed"
        self.assertTrue(self.merge())
        self.files[0]["status"] = "modified"
        self.files[0]["additions"] = 501
        self.assertTrue(self.merge())

    def test_draft_fork_stale_and_links(self):
        self.pr["draft"] = True
        self.assertTrue(self.merge())
        self.pr["draft"] = False
        self.pr["head"]["repo"]["full_name"] = "other/fork"
        self.assertTrue(self.merge())
        self.pr["head"]["repo"]["full_name"] = REPO
        self.pr["base"]["sha"] = SHA
        self.assertTrue(self.merge())
        self.pr["base"]["sha"] = BASE
        self.graph["closingIssuesReferences"]["nodes"] = []
        self.assertTrue(self.merge())

    def test_ruleset_must_be_active(self):
        self.assertTrue(rules_ok(self.rules, self.policy))
        self.rules["bypass_actors"] = [{"actor_id": 1}]
        self.assertTrue(self.merge())

    def test_missing_evidence_raises_not_passes(self):
        del self.graph["reviewThreads"]
        with self.assertRaises(KeyError):
            self.merge()

    def test_owner_approval_is_sha_bound_and_revocable(self):
        c = {"id": 1, "user": {"login": "Sander-HST"}, "author_association": "OWNER",
             "body": "/phase5 approve " + SHA, "created_at": "t1", "updated_at": "t1"}
        self.assertEqual(owner_approval([c], "Sander-HST", SHA), SHA)
        self.assertIsNone(owner_approval([c], "Sander-HST", BASE))
        self.assertIsNone(owner_approval([dict(c, updated_at="t2")], "Sander-HST", SHA))
        self.assertIsNone(owner_approval([dict(c, user={"login": "agent"})], "Sander-HST", SHA))
        revoke = dict(c, id=2, body="/phase5 revoke", created_at="t2", updated_at="t2")
        self.assertIsNone(owner_approval([c, revoke], "Sander-HST", SHA))

    def test_checked_in_policy_inert(self):
        policy = json.loads((ROOT / "policy.json").read_text())
        self.assertEqual(policy["mode"], "dry-run")
        self.assertEqual(policy["approved_issues"], {})
        self.assertEqual(policy["trusted_reviewers"], [])


    def test_read_only_end_to_end_and_stale_base(self):
        policy = json.loads((ROOT / "policy.json").read_text())
        owner, pr, issue, rules = self, self.pr, self.issue, self.rules

        class Fake:
            count = 0

            def get(self, suffix, paginate=False):
                if suffix == "":
                    return {"full_name": REPO, "default_branch": "main"}
                if suffix == "branches/main":
                    self.count += 1
                    return {"commit": {"sha": BASE if self.count <= 2 else SHA}}
                if suffix == "rulesets/30688491":
                    return rules
                if suffix.startswith("issues?"):
                    return [issue]
                if suffix.startswith("pulls?"):
                    return [pr]
                if suffix == "pulls/100":
                    return pr
                owner.fail(f"unexpected API call: {suffix}")

        f = Fake()
        results = run(f, policy)
        self.assertEqual(results["mode"], "dry-run")
        self.assertFalse(results["merge"][0]["eligible"])
        self.assertFalse(results["dispatch"][0]["eligible"])
        f.count = 1
        with self.assertRaises(ValueError):
            run(f, policy)


if __name__ == "__main__":
    unittest.main()
