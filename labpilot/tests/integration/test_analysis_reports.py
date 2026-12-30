import hashlib
import json
import sys
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.main import create_app

CLIENT_HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}


def _client(tmp_path: Path, root: Path) -> TestClient:
    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": json.dumps([str(root)]),
            "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
            "LABPILOT_ALLOW_CPU_SMOKE": "true",
            "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )
    return TestClient(create_app(settings), headers=CLIENT_HEADERS)


def _stored_runs(client: TestClient, root: Path) -> list:
    project = root / "project"
    project.mkdir()
    (project / "train.py").write_text("print('training')\n", encoding="utf-8")
    profile = client.post("/projects/scan", json={"project_path": str(project)}).json()
    experiment = client.post(
        "/experiments",
        json={
            "project_id": profile["project_id"],
            "name": "comparison",
            "objective": "Compare recorded validation loss.",
            "config": {"dataset": "fixture-v1", "hyperparameters": {"batch_size": 4}},
        },
    ).json()
    runs = []
    for seed, val_loss in ((1, 0.5), (2, 0.4)):
        draft = client.post(
            "/experiments/{}/runs".format(experiment["id"]),
            json={
                "python_path": sys.executable,
                "train_entry": "train.py",
                "gpu_id": -1,
                "seed": seed,
                "run_kind": "smoke",
            },
        ).json()
        database = client.app.state.database
        stdout = Path(draft["stdout_path"])
        stdout.write_text(
            "epoch=1 train_loss=.8 val_loss={} accuracy=.75\n".format(val_loss),
            encoding="utf-8",
        )
        database.execute(
            """
            UPDATE runs SET status = 'SUCCEEDED', start_time = ?, end_time = ?,
                exit_code = 0 WHERE id = ?
            """,
            ("2026-09-09T00:00:00+00:00", "2026-09-09T00:00:01+00:00", draft["id"]),
        )
        database.execute(
            """
            INSERT INTO metrics (run_id, epoch, val_loss, accuracy)
            VALUES (?, 1, ?, .75)
            """,
            (draft["id"], val_loss),
        )
        runs.append(draft)
    return runs


def test_run_context_returns_bounded_fields_only(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    with _client(tmp_path, root) as client:
        runs = _stored_runs(client, root)
        context = client.get("/api/v1/runs/{}/context".format(runs[0]["id"]))

    assert context.status_code == 200
    body = context.json()
    assert set(body) == {"project", "experiment", "run"}
    assert body["run"]["id"] == runs[0]["id"]
    assert body["run"]["status"] == "SUCCEEDED"
    assert body["run"]["metrics"][0]["val_loss"] == 0.5
    serialized = json.dumps(body)
    assert "command" not in body["run"]
    assert "environment" not in body["run"]
    assert "print('training')" not in serialized


def test_compare_diagnose_and_persist_report(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    with _client(tmp_path, root) as client:
        runs = _stored_runs(client, root)
        run_ids = [run["id"] for run in runs]
        comparison = client.post(
            "/api/v1/analysis/compare",
            json={"run_ids": run_ids, "metric": "val_loss"},
        )
        diagnosis = client.post(
            "/api/v1/analysis/diagnose",
            json={"run_id": run_ids[0]},
        )
        report = client.post(
            "/api/v1/reports/generate",
            json={"run_ids": run_ids, "title": "Fixture report"},
        )
        stored = client.get("/api/v1/reports/{}".format(report.json()["report_id"]))

    assert comparison.status_code == 200
    assert comparison.json()["ranking"] == [run_ids[1], run_ids[0]]
    assert comparison.json()["fairness"]["comparable"] is False
    assert diagnosis.status_code == 200
    assert diagnosis.json()["diagnostics"] == []
    assert report.status_code == 200
    assert len(report.json()["sha256"]) == 64
    assert Path(report.json()["path"]).is_file()
    assert stored.status_code == 200
    assert stored.json()["markdown"].startswith("# Fixture report")
    assert "显著创新" not in stored.json()["markdown"]
    assert "工业生产" not in stored.json()["markdown"]


def test_get_report_rejects_tampering_path_escape_and_symlink(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    with _client(tmp_path, root) as client:
        runs = _stored_runs(client, root)
        generated = client.post(
            "/api/v1/reports/generate",
            json={"run_ids": [runs[0]["id"]]},
        ).json()
        report_id = generated["report_id"]
        report_path = Path(generated["path"])
        original = report_path.read_bytes()

        report_path.write_bytes(b"X" + original[1:])
        tampered = client.get("/api/v1/reports/{}".format(report_id))

        report_path.write_bytes(original)
        outside = tmp_path / "outside.md"
        outside.write_text("outside", encoding="utf-8")
        client.app.state.database.execute(
            "UPDATE artifacts SET path = ?, size_bytes = ?, sha256 = ? WHERE id = ?",
            (
                str(outside),
                outside.stat().st_size,
                hashlib.sha256(outside.read_bytes()).hexdigest(),
                report_id,
            ),
        )
        escaped = client.get("/api/v1/reports/{}".format(report_id))

        client.app.state.database.execute(
            "UPDATE artifacts SET path = ?, size_bytes = ?, sha256 = ? WHERE id = ?",
            (
                str(report_path),
                len(original),
                hashlib.sha256(original).hexdigest(),
                report_id,
            ),
        )
        report_path.unlink()
        try:
            report_path.symlink_to(outside)
        except OSError:
            pytest.skip("symbolic links are not available")
        symlink = client.get("/api/v1/reports/{}".format(report_id))

    assert tampered.status_code == 409
    assert tampered.json()["error_code"] == "REPORT_INTEGRITY_FAILED"
    assert escaped.status_code == 500
    assert escaped.json()["error_code"] == "REPORT_PATH_INVALID"
    assert symlink.status_code == 500
    assert symlink.json()["error_code"] == "REPORT_FILE_INVALID"
