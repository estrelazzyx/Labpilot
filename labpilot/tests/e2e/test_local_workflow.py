import json
import sys
import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

CLIENT_HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}


def test_complete_local_smoke_workflow(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    project = root / "training-project"
    (project / "checkpoints").mkdir(parents=True)
    (project / "train.py").write_text(
        "from pathlib import Path\n"
        "for epoch in range(1, 3):\n"
        "    print(f'epoch={epoch} step={epoch * 2} train_loss={1 / epoch:.3f} "
        "val_loss={.8 / epoch:.3f} accuracy={.7 + epoch * .1:.3f}', flush=True)\n"
        "Path('checkpoints/final.pt').write_bytes(b'fixture checkpoint')\n",
        encoding="utf-8",
    )
    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": json.dumps([str(root)]),
            "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
            "LABPILOT_ALLOW_CPU_SMOKE": "true",
            "LABPILOT_RUN_TIMEOUT_SECONDS": "10",
            "LABPILOT_WORKER_POLL_INTERVAL_MS": "20",
            "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )

    with TestClient(create_app(settings), headers=CLIENT_HEADERS) as client:
        profile = client.post("/api/v1/projects/scan", json={"project_path": str(project)})
        environment = client.post(
            "/api/v1/environment/inspect",
            json={"python_path": sys.executable, "timeout_seconds": 10},
        )
        experiment = client.post(
            "/api/v1/experiments",
            json={
                "project_id": profile.json()["project_id"],
                "name": "local-e2e-smoke",
                "objective": "Verify the complete local experiment workflow.",
                "config": {
                    "dataset": "generated-fixture-v1",
                    "hyperparameters": {"epochs": 2},
                },
            },
        )
        validation = client.post(
            "/api/v1/experiments/{}/validate".format(experiment.json()["id"]),
            json={
                "python_path": sys.executable,
                "train_entry": "train.py",
                "gpu_id": -1,
                "seed": 42,
                "run_kind": "smoke",
            },
        )
        draft = client.post(
            "/api/v1/experiments/{}/runs".format(experiment.json()["id"]),
            json=validation.json()["normalized_config"]
            | {"python_path": sys.executable},
        )
        approval_id = draft.json()["approval"]["id"]
        decision = client.post(
            "/api/v1/approvals/{}/decision".format(approval_id),
            json={"approved": True, "reason": "Approved local fixture smoke run."},
        )
        submitted = client.post(
            "/api/v1/runs/{}/submit".format(draft.json()["id"]),
            json={"approval_id": approval_id},
        )

        status = submitted
        for unused_attempt in range(200):
            status = client.get("/api/v1/runs/{}".format(draft.json()["id"]))
            if status.json()["status"] in {
                "SUCCEEDED",
                "FAILED",
                "CANCELLED",
                "TIMEOUT",
            }:
                break
            time.sleep(0.05)

        logs = client.get("/api/v1/runs/{}/logs".format(draft.json()["id"]))
        artifacts = client.get(
            "/api/v1/runs/{}/artifacts".format(draft.json()["id"])
        )
        diagnosis = client.post(
            "/api/v1/analysis/diagnose", json={"run_id": draft.json()["id"]}
        )
        report = client.post(
            "/api/v1/reports/generate",
            json={"run_ids": [draft.json()["id"]], "title": "Local E2E Report"},
        )

    assert profile.status_code == 200
    assert environment.status_code == 200
    assert experiment.status_code == 200
    assert validation.status_code == 200
    assert validation.json()["status"] == "VALIDATED"
    assert draft.status_code == 200
    assert decision.json()["status"] == "APPROVED"
    assert submitted.status_code == 200
    assert status.json()["status"] == "SUCCEEDED"
    assert [metric["epoch"] for metric in status.json()["metrics"]] == [1, 2]
    assert "accuracy=0.900" in "".join(logs.json()["stdout"])
    checkpoints = [item for item in artifacts.json() if item["type"] == "checkpoint"]
    assert len(checkpoints) == 1
    assert len(checkpoints[0]["sha256"]) == 64
    assert diagnosis.json()["diagnostics"] == []
    assert report.status_code == 200
    assert Path(report.json()["path"]).is_file()
