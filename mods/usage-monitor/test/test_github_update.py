import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


spec = importlib.util.spec_from_file_location(
    "github_update", Path(__file__).parents[1] / "helpers" / "github_update.py"
)
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)


class UpdateTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.repo = Path(scratch.name) / "remote"
        self.home = Path(scratch.name) / "herdr"
        self.repo.mkdir()
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.com")
        self.mod = self.repo / "mods" / "usage-monitor"
        (self.mod / "helpers").mkdir(parents=True)
        (self.mod / "mod.json").write_text('{}', encoding="utf-8")
        (self.mod / "helpers" / "github_update.py").write_text("# updater", encoding="utf-8")
        self.first = self.publish("one")
        self.installed = self.home / "mods" / "usage-monitor"
        shutil.copytree(self.mod, self.installed)
        updater.record_checkout(self.home, self.repo)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True, stderr=subprocess.DEVNULL).strip()

    def publish(self, code):
        (self.mod / "main.js").write_text(code, encoding="utf-8")
        self.git("add", "--all")
        self.git("commit", "-m", code)
        return self.git("rev-parse", "HEAD")

    def update(self, validate=lambda _: True):
        return updater.update(self.home, source=str(self.repo), validate=validate)

    def test_updates_mod_only_and_checks_staged_candidate(self):
        (self.installed / "runtime.json").write_text('{"node":"custom"}', encoding="utf-8")
        (self.home / "mods" / "other").mkdir()
        revision = self.publish("two")
        seen = []
        result = self.update(lambda candidate: seen.append((candidate / "main.js").read_text()) or True)
        self.assertEqual(result["status"], "updated")
        self.assertEqual(result["installedRevision"], revision)
        self.assertEqual(seen, ["two"])
        self.assertEqual((self.installed / "main.js").read_text(), "two")
        self.assertTrue((self.installed / "runtime.json").is_file())
        self.assertTrue((self.home / "mods" / "other").is_dir())
        self.assertEqual(self.update()["status"], "current")

    def test_failed_validation_keeps_installed_copy(self):
        self.publish("broken")
        self.assertEqual(self.update(lambda _: False)["status"], "validation-failed")
        self.assertEqual((self.installed / "main.js").read_text(), "one")

    def test_local_changes_and_rewritten_history_are_protected(self):
        self.publish("two")
        (self.installed / "main.js").write_text("local", encoding="utf-8")
        self.assertEqual(self.update()["status"], "local-changes")
        (self.installed / "main.js").write_text("one", encoding="utf-8")
        self.git("checkout", "--orphan", "rewrite")
        self.publish("unrelated")
        self.git("branch", "-M", "main")
        self.assertEqual(self.update()["status"], "diverged")
        self.assertEqual((self.installed / "main.js").read_text(), "one")


if __name__ == "__main__":
    unittest.main()
