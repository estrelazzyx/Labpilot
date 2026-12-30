import hashlib
import json
from pathlib import Path
import signal
import subprocess
import sys
import time

import pytest
from fastapi.testclient import TestClient

from app import patch_batches
from app.config import Settings
from app.database import Database
from app.main import create_app

SCOPE = "conversation-a"
HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}
LABELS = "labels.py"
SETTINGS = "settings.json"


def content(path, value):
    return (f"LABEL = {value!r}\n" if path == LABELS else json.dumps({"label": value}, ensure_ascii=False) + "\n")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture()
def project(tmp_path):
    root = tmp_path / "project"
    root.mkdir()
    for name in (LABELS, SETTINGS):
        (root / name).write_text(content(name, "原始"), encoding="utf-8")
    (root / "checks.py").write_text(
        "from pathlib import Path\nimport json\nfrom labels import LABEL\n"
        "def test_pair():\n"
        "    assert LABEL == json.loads(Path('settings.json').read_text())['label']\n"
        "if __name__ == '__main__': test_pair()\n",
        encoding="utf-8",
    )
    settings = Settings.from_env({
        "LABPILOT_STATE_DIR": str(tmp_path / "state"),
        "LABPILOT_ALLOWED_ROOTS": json.dumps([str(root)]),
        "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
        "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
        "LABPILOT_RUN_TIMEOUT_SECONDS": "15",
        "LABPILOT_API_TOKEN": "test-token",
    })
    with TestClient(create_app(settings), headers=HEADERS) as client:
        profile = client.post("/api/v1/projects/scan", json={"project_path": str(root)}).json()
        yield root, settings, client, profile["project_id"]


def proposed(client, root, project_id, value, parent=None, rebase=False, scope=SCOPE, paths=(LABELS, SETTINGS)):
    return client.post("/api/v1/patch-batches", json={
        "scope": scope, "project_id": project_id, "parent_id": parent, "rebase": rebase, "reason": "Fixture",
        "files": [{"path": path, "content": content(path, value), "expected_sha256": digest(root / path)} for path in paths],
    })


def operation(client, id, name, scope=SCOPE, **kwargs):
    return client.post(f"/api/v1/patch-batches/{id}/{name}", json={"scope": scope, **kwargs})


def approve(client, batch):
    id = batch["id"]
    checks = operation(client, id, "checks", python_path=sys.executable, test_path="checks.py", smoke_path="checks.py")
    assert checks.status_code == 200 and checks.json()["status"] == "SMOKE_PASSED", checks.text
    result = operation(client, id, "prepare")
    assert result.status_code == 200, result.text
    approval = result.json()
    assert len(approval["approval_summary"]["files"]) == 2
    assert approval["approval_summary"]["version"] == batch["version"]
    decision = client.post(f"/api/v1/approvals/{approval['approval_id']}/decision", json={"approved": True})
    assert decision.status_code == 200, decision.text
    return approval["approval_id"]


def test_feedback_stale_version_external_edit_rebase_and_apply_replay(project):
    root, _, client, project_id = project
    first = proposed(client, root, project_id, "草案").json()
    assert first["version"] == 1
    first_approval = approve(client, first)
    preview = operation(client, first["id"], "preview").json()
    assert all("草案" in item["diff_text"] and "original_content" not in item for item in preview["files"])
    assert operation(client, first["id"], "preview", scope="conversation-b").status_code == 404
    assert proposed(client, root, project_id, "最终", first["id"], scope="conversation-b").status_code == 404
    assert proposed(client, root, project_id, "最终", first["id"], paths=(LABELS,)).status_code == 409

    second = proposed(client, root, project_id, "最终", first["id"]).json()
    assert second["version"] == 2 and second["parent_id"] == first["id"]
    assert operation(client, first["id"], "preview").json()["status"] == "SUPERSEDED"
    stale = operation(client, first["id"], "apply", approval_id=first_approval)
    assert stale.status_code == 409 and stale.json()["error_code"] == "PATCH_BATCH_STALE"

    second_approval = approve(client, second)
    assert operation(client, second["id"], "apply", approval_id=first_approval).status_code == 409
    assert operation(client, second["id"], "apply", scope="conversation-b", approval_id=second_approval).status_code == 404
    (root / SETTINGS).write_text(content(SETTINGS, "外部"), encoding="utf-8")
    failed = operation(client, second["id"], "apply", approval_id=second_approval)
    assert failed.status_code == 409 and failed.json()["error_code"] == "PATCH_SOURCE_CHANGED"
    assert (root / LABELS).read_text() == content(LABELS, "原始")
    assert (root / SETTINGS).read_text() == content(SETTINGS, "外部")
    assert proposed(client, root, project_id, "最终", second["id"]).status_code == 409

    third = proposed(client, root, project_id, "最终", second["id"], rebase=True).json()
    assert third["version"] == 3
    third_approval = approve(client, third)
    applied = operation(client, third["id"], "apply", approval_id=third_approval)
    assert applied.status_code == 200 and applied.json()["status"] == "APPLIED"
    before = [(root / name).stat().st_mtime_ns for name in (LABELS, SETTINGS)]
    assert operation(client, third["id"], "apply", approval_id=third_approval).status_code == 409
    assert before == [(root / name).stat().st_mtime_ns for name in (LABELS, SETTINGS)]
    for name in (LABELS, SETTINGS):
        assert (root / name).read_text() == content(name, "最终")


def test_failure_replacing_second_file_restores_first(project, monkeypatch):
    root, _, client, project_id = project
    batch = proposed(client, root, project_id, "最终").json()
    approval = approve(client, batch)
    original_replace = patch_batches._install_replacement
    replaced = []

    def fail_second(path, temporary):
        replaced.append(path.name)
        if path.name == SETTINGS:
            raise OSError("Injected second replace failure")
        original_replace(path, temporary)

    monkeypatch.setattr(patch_batches, "_install_replacement", fail_second)
    failed = operation(client, batch["id"], "apply", approval_id=approval)
    assert failed.status_code == 409 and failed.json()["error_code"] == "PATCH_BATCH_APPLY_FAILED"
    assert replaced == [LABELS, SETTINGS, LABELS]
    assert operation(client, batch["id"], "preview").json()["status"] == "APPLY_FAILED"
    for name in (LABELS, SETTINGS):
        assert (root / name).read_text() == content(name, "原始")


def test_legacy_recovery_preserves_files_without_ownership_evidence(project):
    root, settings, client, project_id = project
    batch = proposed(client, root, project_id, "最终").json()
    database = Database(settings.database_path)
    data = json.loads(database.fetch_one("SELECT data FROM patch_batches WHERE id = ?", (batch["id"],))["data"])
    data["modes"] = {name: 0o644 for name in (LABELS, SETTINGS)}
    database.execute("UPDATE patch_batches SET status = 'APPLYING', data = ? WHERE id = ?", (json.dumps(data), batch["id"]))
    (root / LABELS).write_text(content(LABELS, "最终"), encoding="utf-8")
    with TestClient(create_app(settings), headers=HEADERS) as restarted:
        restored = operation(restarted, batch["id"], "preview").json()
    assert restored["status"] == "RECOVERY_REQUIRED"
    assert restored["recovery"] == {"restored": [], "conflicts": [{"path": LABELS, "reason": "ownership_unverified"}]}
    assert (root / LABELS).read_text() == content(LABELS, "最终")
    assert (root / SETTINGS).read_text() == content(SETTINGS, "原始")


@pytest.mark.parametrize("external", [None, "changed", "same-proposed-bytes"])
def test_sigkill_between_replacements_and_restart(project, external):
    root, settings, client, project_id = project
    child = root.parent / "recovery_child.py"
    child.write_text(
        """import json
import os
from pathlib import Path
import signal
import sys
from fastapi.testclient import TestClient
from app import patch_batches
from app.main import create_app

mode, marker, batch_id, approval_id = sys.argv[1:]
if mode == "interrupt":
    install = patch_batches._install_replacement
    def pause_after_first(path, temporary):
        install(path, temporary)
        if path.name == "labels.py":
            Path(marker).touch()
            signal.pause()
    patch_batches._install_replacement = pause_after_first
with TestClient(create_app(), headers={"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}) as client:
    prefix = "/api/v1/patch-batches"
    scope = {"scope": "conversation-a"}
    apply_path = f"{prefix}/{batch_id}/apply"
    if mode == "interrupt":
        raise RuntimeError(client.post(apply_path, json={**scope, "approval_id": approval_id}).text)
    status = client.post(f"{prefix}/status", json={**scope, "ids": [batch_id]})
    status.raise_for_status()
    other_scope = client.post(f"{prefix}/status", json={"scope": "other", "ids": [batch_id]})
    replay = client.post(apply_path, json={**scope, "approval_id": approval_id})
    print(json.dumps([status.json()[0], replay.status_code, other_scope.status_code]))
""",
        encoding="utf-8",
    )
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(root.parent),
        "PYTHONPATH": str(Path(patch_batches.__file__).parents[1]),
        "PYTHONDONTWRITEBYTECODE": "1",
        "LABPILOT_STATE_DIR": str(settings.state_dir),
        "LABPILOT_ALLOWED_ROOTS": json.dumps([str(root)]),
        "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
        "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
        "LABPILOT_API_TOKEN": "test-token",
    }

    batch = proposed(client, root, project_id, "最终").json()
    approval = approve(client, batch)
    marker = root.parent / "installed-first"
    command = [sys.executable, str(child)]
    args = [str(marker), batch["id"], approval]
    with subprocess.Popen([*command, "interrupt", *args], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        try:
            deadline = time.monotonic() + 12
            while not marker.exists() and process.poll() is None and time.monotonic() < deadline:
                time.sleep(0.02)
            assert marker.exists(), process.communicate(timeout=1)
            assert (root / LABELS).read_text() == content(LABELS, "最终")
            assert (root / SETTINGS).read_text() == content(SETTINGS, "原始")
            database = Database(settings.database_path)
            assert database.fetch_one("SELECT status FROM patch_batches WHERE id = ?", (batch["id"],))["status"] == "APPLYING"
            assert database.fetch_one("SELECT consumed_at FROM approvals WHERE id = ?", (approval,))["consumed_at"]
        finally:
            process.kill()
            process.wait(timeout=5)
        assert process.returncode == -signal.SIGKILL

    changed = root / LABELS
    value = "外部" if external == "changed" else "最终"
    if external == "same-proposed-bytes":
        temporary = root / "external.py"
        temporary.write_text(content(LABELS, value), encoding="utf-8")
        temporary.replace(changed)
    elif external:
        changed.write_text(content(LABELS, value), encoding="utf-8")

    def fingerprints():
        return {name: ((root / name).stat().st_ino, (root / name).stat().st_mtime_ns) for name in (LABELS, SETTINGS)}

    before = fingerprints()

    def restart(id_args=args):
        run = subprocess.run([*command, "restart", *id_args], env=env, capture_output=True, text=True, timeout=12)
        assert run.returncode == 0, run.stderr
        status, replay_code, other_scope_code = json.loads(run.stdout)
        assert replay_code == 409
        assert other_scope_code == 404
        return status

    status = restart()
    assert "approval_id" not in status
    assert fingerprints()[SETTINGS] == before[SETTINGS]
    assert (root / SETTINGS).read_text() == content(SETTINGS, "原始")
    assert not list(root.glob(".labpilot-patch-*"))
    if external:
        assert status["status"] == "RECOVERY_REQUIRED"
        assert status["recovery"] == {"restored": [], "conflicts": [{"path": LABELS, "reason": "external_change"}]}
        assert changed.read_text() == content(LABELS, value)
        assert fingerprints() == before
    else:
        assert status["status"] == "RECOVERED"
        assert status["recovery"] == {"restored": [LABELS], "conflicts": []}
        assert changed.read_text() == content(LABELS, "原始")
    after = fingerprints()
    assert restart() == status
    assert fingerprints() == after

    if external is None:
        fresh = approve(client, batch)
        assert fresh != approval
        assert operation(client, batch["id"], "apply", approval_id=approval).status_code == 409
        assert operation(client, batch["id"], "apply", approval_id=fresh).json()["status"] == "APPLIED"
        applied = fingerprints()
        assert restart([str(marker), batch["id"], fresh])["status"] == "APPLIED"
        assert restart([str(marker), batch["id"], fresh])["status"] == "APPLIED"
        assert all((root / name).read_text() == content(name, "最终") for name in (LABELS, SETTINGS))
        assert fingerprints() == applied


def test_batch_rejects_symlink_target_and_requires_checks(project):
    root, _, client, project_id = project
    unrelated = root.parent / "unrelated.py"
    unrelated.write_text("OUTSIDE = True\n")
    (root / "outside.py").symlink_to(unrelated)
    response = proposed(client, root, project_id, "最终", paths=("outside.py", SETTINGS))
    assert response.status_code == 422
    assert response.json()["error_code"] == "PATCH_SYMLINK_NOT_ALLOWED"
    assert unrelated.read_text() == "OUTSIDE = True\n"
    batch = proposed(client, root, project_id, "最终").json()
    assert operation(client, batch["id"], "prepare").status_code == 409
    assert all((root / name).read_text() == content(name, "原始") for name in (LABELS, SETTINGS))
