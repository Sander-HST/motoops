from contextlib import redirect_stdout
from io import StringIO
import json
import unittest
from unittest.mock import patch

import local_rehearsal as local

BASE = "b" * 64


class LocalContextTests(unittest.TestCase):
    def values(self, *, branch="main", dirty="", sha=BASE, owner="Sander-HST"):
        return [str(local.ROOT), branch, dirty, sha, owner]

    def test_clean_owner_context(self):
        with patch.dict("os.environ", {}, clear=True), patch.object(local, "output", side_effect=self.values()):
            self.assertEqual(local.verify_context(), BASE)

    def test_wrong_context_denies(self):
        for kwargs in ({"branch": "feature"}, {"dirty": " M policy"}, {"sha": "invalid"}, {"owner": "other"}):
            with self.subTest(kwargs=kwargs), patch.dict("os.environ", {}, clear=True), \
                    patch.object(local, "output", side_effect=self.values(**kwargs)):
                with self.assertRaises(ValueError):
                    local.verify_context()

    def test_no_environment_credentials_or_hosted_context(self):
        for var in ("GH_TOKEN", "GITHUB_TOKEN", "GITHUB_ACTIONS"):
            with self.subTest(var=var), patch.dict("os.environ", {var: "present"}, clear=True):
                with self.assertRaises(ValueError):
                    local.verify_context()

    def test_changed_checkout_does_not_emit_candidate(self):
        out = StringIO()
        with patch.object(local, "verify_context", side_effect=[BASE, "a" * 64]), \
                patch.object(local, "rehearse", return_value={"candidate": {"action": "dispatch"}}), redirect_stdout(out):
            self.assertEqual(local.main(), 1)
        result = json.loads(out.getvalue())
        self.assertIs(result["write_performed"], False)
        self.assertNotIn("candidate", result)
