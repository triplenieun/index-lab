"""Exercise deployment decisions using a disposable history DB and no external commands."""
from contextlib import closing
from copy import deepcopy
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import call, patch

import auto_deploy as deployer


SHA = "a" * 40
OLDER = "b" * 40
REPO = "example/index-lab"
SETTINGS = {"repo": REPO, "repo_id": 10, "owner_id": 20}


def successful_run():
    repo = {"id": 10, "owner": {"id": 20}, "full_name": REPO}
    return {"head_branch": "main", "event": "push", "status": "completed", "conclusion": "success",
            "head_sha": SHA, "path": deployer.WORKFLOW, "repository": repo, "head_repository": deepcopy(repo)}


class EligibilityTest(unittest.TestCase):
    def test_only_successful_main_pushes_for_expected_workflow_are_eligible(self):
        self.assertTrue(deployer.eligible(SETTINGS, successful_run()))
        self.assertFalse(deployer.eligible(SETTINGS, None))
        for key, value in (
                ("event", "pull_request"), ("event", "workflow_dispatch"), ("head_branch", "topic"),
                ("status", "in_progress"), ("conclusion", "failure"), ("conclusion", "cancelled"),
                ("path", ".github/workflows/other.yml"), ("head_sha", SHA[:7])):
            with self.subTest(key=key, value=value):
                self.assertFalse(deployer.eligible(SETTINGS, {**successful_run(), key: value}))

    def test_both_repositories_must_match_name_id_and_owner(self):
        for field in ("repository", "head_repository"):
            for change in ({"full_name": "other/index-lab"}, {"id": 99}, {"owner": {"id": 99}}):
                with self.subTest(field=field, change=change):
                    run = successful_run()
                    run[field].update(change)
                    self.assertFalse(deployer.eligible(SETTINGS, run))


class DeploymentTest(unittest.TestCase):
    def mocked(self, target, **kwargs):
        patcher = patch.object(deployer, target, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.settings = {**SETTINGS, "directory": str(self.root)}
        self.mocked("STATE", new=self.root)
        chdir = patch.object(deployer.os, "chdir")
        self.addCleanup(chdir.stop)
        chdir.start()
        self.github = self.mocked("github", return_value={"workflow_runs": [successful_run()]})
        self.head = self.mocked("current_head", return_value=SHA)
        self.stage = self.mocked("stage")
        self.execute = self.mocked("execute")
        self.capture = self.mocked("capture", return_value=SHA)
        self.previous = {"api": "sha256:previous-api", "web": "sha256:previous-web"}
        self.mocked("active_images", return_value=self.previous)
        self.activate = self.mocked("activate")
        self.db = self.root / "history.sqlite"
        self.mocked("database_path", return_value=self.db)
        self.backup = self.root / "before-update.sqlite"
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("CREATE TABLE runs (status TEXT)")
            conn.execute("INSERT INTO runs VALUES ('COMPLETED')")

    def run_deployment(self):
        deployer.deploy(self.settings)

    def statuses(self, path):
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as conn:
            return [row[0] for row in conn.execute("SELECT status FROM runs ORDER BY rowid")]

    def mark_busy(self, status):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("INSERT INTO runs VALUES (?)", (status,))

    def test_skips_empty_or_unsuccessful_run_lists(self):
        for runs in ([], [{**successful_run(), "conclusion": "failure"}]):
            with self.subTest(runs=runs):
                self.github.return_value = {"workflow_runs": runs}
                self.run_deployment()
        self.head.assert_not_called()
        self.stage.assert_not_called()
        self.activate.assert_not_called()

    def test_skips_revisions_already_active_or_previously_failed(self):
        for name in ("current", "failed"):
            marker = self.root / name
            marker.write_text(SHA + "\n")
            with self.subTest(marker=name):
                self.run_deployment()
                self.head.assert_not_called()
                self.activate.assert_not_called()
            marker.unlink()

    def test_skips_if_ci_commit_is_no_longer_head(self):
        self.head.return_value = OLDER
        self.run_deployment()
        self.stage.assert_not_called()
        self.assertFalse(self.backup.exists())
        self.activate.assert_not_called()

    def test_checks_head_again_after_build(self):
        self.head.side_effect = [SHA, OLDER]
        self.run_deployment()
        self.stage.assert_called_once()
        self.assertFalse(self.backup.exists())
        self.activate.assert_not_called()

    def test_skips_build_if_benchmark_is_queued(self):
        self.mark_busy("QUEUED")
        self.run_deployment()
        self.stage.assert_not_called()
        self.assertFalse(self.backup.exists())
        self.activate.assert_not_called()

    def test_defers_activation_if_benchmark_started_during_build(self):
        self.stage.side_effect = lambda *_: self.mark_busy("RUNNING")
        self.run_deployment()
        self.assertEqual(self.statuses(self.db), ["COMPLETED", "RUNNING"])
        self.assertFalse(self.backup.exists())
        self.activate.assert_not_called()
        self.assertFalse((self.root / "failed").exists())

    def test_build_failure_preserves_current_release(self):
        (self.root / "current").write_text(OLDER)
        self.stage.side_effect = RuntimeError("build failed")
        with self.assertRaisesRegex(RuntimeError, "build failed"):
            self.run_deployment()
        self.assertEqual((self.root / "current").read_text(), OLDER)
        self.assertFalse(self.backup.exists())
        self.activate.assert_not_called()

    def test_creates_readable_history_backup_before_activating_and_marking_current(self):
        def check_backup(images):
            self.assertEqual(self.statuses(self.backup), ["COMPLETED"])
            self.assertEqual(images, {"api": "index-lab-api:candidate", "web": "index-lab-web:candidate"})
            self.assertFalse((self.root / "current").exists())

        self.activate.side_effect = check_backup
        self.run_deployment()
        self.activate.assert_called_once()
        self.mark_busy("QUEUED")
        self.assertEqual(self.statuses(self.backup), ["COMPLETED"])
        self.assertEqual((self.root / "current").read_text().strip(), SHA)
        self.assertFalse((self.root / "failed").exists())
        self.execute.assert_has_calls([
            call("docker", "tag", self.previous[s], f"index-lab-{s}:previous") for s in deployer.SERVICES])

    def test_restores_previous_images_and_suppresses_retry_when_health_check_fails(self):
        (self.root / "current").write_text(OLDER)
        self.activate.side_effect = [RuntimeError("health check failed"), None]
        with self.assertRaisesRegex(RuntimeError, "health check failed"):
            self.run_deployment()
        self.assertEqual(self.activate.call_args_list, [
            call({"api": "index-lab-api:candidate", "web": "index-lab-web:candidate"}), call(self.previous)])
        self.assertEqual((self.root / "current").read_text(), OLDER)
        self.assertEqual((self.root / "failed").read_text().strip(), SHA)
        self.assertEqual(self.statuses(self.backup), ["COMPLETED"])
        self.run_deployment()
        self.assertEqual(self.activate.call_count, 2)

    def test_rolls_back_if_running_image_label_does_not_match_tested_commit(self):
        self.capture.return_value = OLDER
        with self.assertRaisesRegex(RuntimeError, "revision mismatch"):
            self.run_deployment()
        self.assertEqual(self.activate.call_args_list[-1], call(self.previous))
        self.assertEqual((self.root / "failed").read_text().strip(), SHA)
        self.assertFalse((self.root / "current").exists())


if __name__ == "__main__":
    unittest.main()
