import json
from pathlib import Path
import unittest

from repair_metadata import plan


class MetadataTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads(Path(__file__).with_name("metadata-repair.json").read_text())

    def test_exact_additions_and_idempotency(self):
        manifest = self.manifest

        class Fake:
            applied = False
            def get(self, suffix, paginate=False):
                number = suffix.split("/")[1]
                if "dependencies" in suffix:
                    return [{"id": n + 1000} for n in manifest["add_blocked_by"][number]] if self.applied else []
                return {"id": int(number) + 1000, "title": manifest["titles"][number],
                        "state": "open", "labels": [{"name": n} for n in
                        manifest["add_labels"].get(number, [])] if self.applied else []}

        f = Fake()
        changes = plan(f, manifest)
        self.assertEqual(len(changes), 10)
        self.assertEqual(sum("dependencies" in e for e, _ in changes), 8)
        f.applied = True
        self.assertEqual(plan(f, manifest), [])

    def test_identity_change_stops(self):
        class Fake:
            def get(self, suffix, paginate=False):
                return {"title": "different", "id": 99}

        with self.assertRaises(ValueError):
            plan(Fake(), self.manifest)


if __name__ == "__main__":
    unittest.main()
