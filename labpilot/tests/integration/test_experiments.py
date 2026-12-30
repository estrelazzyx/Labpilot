import json
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Tuple

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.database import Database
from app.errors import ApiError
from app.experiments import (
    config_digest,
    consume_approval,
    decide_approval,
    request_approval,
)
from app.main import create_app

CLIENT_HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}


def _settings(tmp_path: Path, project_root: Path) -> Settings:
    return Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": json.dumps([str(project_root)]),
            "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
            "LABPILOT_ALLOW_CPU_SMOKE": "true",
            "LABPILOT_APPROVAL_TTL_SECONDS": "60",
            "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )


def _project(root: Path) -> Path:
    project = root / "fixture"
    project.mkdir()
    (project / "train.py").write_text(
        "print('epoch=1 train_loss=.5 accuracy=.8')\n",
        encoding="utf-8",
    )
    return project


def _draft(client: TestClient, project: Path) -> Tuple[dict, dict]:
    scanned = client.post("/api/v1/projects/scan", json={"project_path": str(project)})
    assert scanned.status_code == 200
    created = client.post(
        "/api/v1/experiments",
        json={
            "project_id": scanned.json()["project_id"],
            "name": "smoke",
            "objective": "Verify the training workflow.",
            "config": {"dataset": "fixture-v1", "hyperparameters": {"epochs": 1}},
        },
    )
    assert created.status_code == 200
    run = client.post(
        "/api/v1/experiments/{}/runs".format(created.json()["id"]),
        json={
            "python_path": sys.executable,
            "train_entry": "train.py",
            "gpu_id": -1,
            "seed": 7,
            "run_kind": "smoke",
        },
    )
    assert run.status_code == 200
    return created.json(), run.json()


def test_http_run_requires_database_approval(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    project = _project(root)
    monkeypatch.setattr("app.runs.launch_worker", lambda settings, run_id: 2468)

    with TestClient(create_app(_settings(tmp_path, root)), headers=CLIENT_HEADERS) as client:
        experiment, draft = _draft(client, project)
        rejected = client.post(
            "/api/v1/runs/{}/submit".format(draft["id"]),
            json={"approval_id": draft["approval"]["id"]},
        )
        approval = client.post(
            "/api/v1/approvals/{}/decision".format(draft["approval"]["id"]),
            json={"approved": True, "reason": "Run the reviewed smoke configuration."},
        )
        submitted = client.post(
            "/api/v1/runs/{}/submit".format(draft["id"]),
            json={"approval_id": draft["approval"]["id"]},
        )
        replay = client.post(
            "/api/v1/runs/{}/submit".format(draft["id"]),
            json={"approval_id": draft["approval"]["id"]},
        )
        stored_experiment = client.get(
            "/api/v1/experiments/{}".format(experiment["id"])
        )

    assert rejected.status_code == 409
    assert rejected.json()["error_code"] == "APPROVAL_INVALID"
    assert approval.status_code == 200
    assert submitted.status_code == 200
    assert submitted.json()["status"] == "QUEUED"
    assert submitted.json()["worker_pid"] == 2468
    assert submitted.json()["metadata"]["seed"] == 7
    assert draft["approval_summary"] == {
        "run_kind": "smoke",
        "python_path": str(Path(sys.executable).resolve()),
        "train_entry": "train.py",
        "command_args": [],
        "gpu_id": -1,
        "seed": 7,
        "environment": {},
    }
    snapshot = submitted.json()["metadata"]["environment_snapshot"]
    assert snapshot["python"]["path"] == str(Path(sys.executable).resolve())
    assert "torch" in snapshot
    assert replay.status_code == 409
    assert stored_experiment.json()["config"] == {
        "dataset": "fixture-v1",
        "hyperparameters": {"epochs": 1},
    }


def test_validate_is_read_only_for_experiment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    project = _project(root)
    monkeypatch.setattr(
        "app.experiments.probe_environment",
        lambda *args, **kwargs: pytest.fail("smoke validation must not probe the environment"),
    )

    with TestClient(create_app(_settings(tmp_path, root)), headers=CLIENT_HEADERS) as client:
        scanned = client.post("/projects/scan", json={"project_path": str(project)})
        experiment = client.post(
            "/experiments",
            json={
                "project_id": scanned.json()["project_id"],
                "name": "validation",
                "objective": "Validate without mutation.",
            },
        ).json()
        before = client.app.state.database.fetch_one(
            "SELECT status, validation_digest, updated_at FROM experiments WHERE id = ?",
            (experiment["id"],),
        )
        validated = client.post(
            "/experiments/{}/validate".format(experiment["id"]),
            json={
                "python_path": sys.executable,
                "train_entry": "train.py",
                "gpu_id": -1,
                "run_kind": "smoke",
            },
        )
        after = client.app.state.database.fetch_one(
            "SELECT status, validation_digest, updated_at FROM experiments WHERE id = ?",
            (experiment["id"],),
        )

    assert validated.status_code == 200
    assert validated.json()["status"] == "VALIDATED"
    assert before == after


def test_formal_validate_probes_selected_gpu_without_database_mutation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    project = _project(root)
    probe_calls = []

    def probe(python_path, allowed_pythons, *, gpu_index, timeout_seconds):
        probe_calls.append((python_path, allowed_pythons, gpu_index, timeout_seconds))
        return {
            "python": {"path": python_path},
            "torch": {"cuda_available": True},
            "gpus": [{"index": gpu_index, "name": "NVIDIA fixture"}],
            "warnings": [],
        }

    monkeypatch.setattr("app.experiments.probe_environment", probe)
    settings = _settings(tmp_path, root)
    with TestClient(create_app(settings), headers=CLIENT_HEADERS) as client:
        scanned = client.post("/projects/scan", json={"project_path": str(project)})
        experiment = client.post(
            "/experiments",
            json={
                "project_id": scanned.json()["project_id"],
                "name": "formal validation",
                "objective": "Validate formal hardware.",
            },
        ).json()
        before = client.app.state.database.fetch_one(
            "SELECT status, validation_digest, updated_at FROM experiments WHERE id = ?",
            (experiment["id"],),
        )
        validated = client.post(
            "/experiments/{}/validate".format(experiment["id"]),
            json={
                "python_path": sys.executable,
                "train_entry": "train.py",
                "gpu_id": 2,
                "run_kind": "formal",
            },
        )
        after = client.app.state.database.fetch_one(
            "SELECT status, validation_digest, updated_at FROM experiments WHERE id = ?",
            (experiment["id"],),
        )

    assert validated.status_code == 200
    assert before == after
    assert probe_calls == [
        (
            str(Path(sys.executable).resolve()),
            settings.allowed_python_executables,
            2,
            5,
        )
    ]


def test_approval_expiration_and_mismatch_are_rejected(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    settings = _settings(tmp_path, root)
    settings.create_state_dir()
    database = Database(settings.database_path)
    database.initialize()
    approval = request_approval(database, settings, "submit_run", "run-a", "digest-a")
    decide_approval(database, str(approval["id"]), True, None)

    with database.transaction() as connection:
        with pytest.raises(ApiError, match="exact operation") as mismatch:
            consume_approval(connection, str(approval["id"]), "submit_run", "run-a", "digest-b")
    assert mismatch.value.error_code == "APPROVAL_MISMATCH"

    expired = request_approval(database, settings, "submit_run", "run-b", "digest-b")
    decide_approval(database, str(expired["id"]), True, None)
    database.execute(
        "UPDATE approvals SET expires_at = ? WHERE id = ?",
        (
            (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat(),
            expired["id"],
        ),
    )
    with database.transaction() as connection:
        with pytest.raises(ApiError, match="expired") as expiration:
            consume_approval(connection, str(expired["id"]), "submit_run", "run-b", "digest-b")
    assert expiration.value.error_code == "APPROVAL_EXPIRED"
    stored_expired = database.fetch_one(
        "SELECT status FROM approvals WHERE id = ?", (expired["id"],)
    )
    assert stored_expired is not None
    assert stored_expired["status"] == "EXPIRED"


def test_approval_can_be_consumed_only_once_concurrently(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    settings = _settings(tmp_path, root)
    settings.create_state_dir()
    database = Database(settings.database_path)
    database.initialize()
    digest = config_digest({"run_id": "run-c"})
    approval = request_approval(database, settings, "submit_run", "run-c", digest)
    decide_approval(database, str(approval["id"]), True, None)
    barrier = threading.Barrier(2)
    outcomes = []

    def consume() -> None:
        barrier.wait()
        try:
            with database.transaction() as connection:
                consume_approval(
                    connection,
                    str(approval["id"]),
                    "submit_run",
                    "run-c",
                    digest,
                )
            outcomes.append("consumed")
        except ApiError as error:
            outcomes.append(error.error_code)

    threads = [threading.Thread(target=consume) for unused_index in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(outcomes) == ["APPROVAL_INVALID", "consumed"]


def test_experiment_overwrite_and_archive_require_matching_approval(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    project = _project(root)

    with TestClient(create_app(_settings(tmp_path, root)), headers=CLIENT_HEADERS) as client:
        experiment, unused_draft = _draft(client, project)
        proposed = {
            "name": "updated",
            "objective": "Updated objective.",
            "config": {"dataset": "fixture-v2"},
        }
        approval_request = client.patch(
            "/experiments/{}".format(experiment["id"]), json=proposed
        )
        blocked = client.patch(
            "/experiments/{}".format(experiment["id"]),
            json={**proposed, "approval_id": "approval-missing"},
        )
        approval_id = approval_request.json()["approval"]["id"]
        client.post(
            "/approvals/{}/decision".format(approval_id),
            json={"approved": True},
        )
        updated = client.patch(
            "/experiments/{}".format(experiment["id"]),
            json={**proposed, "approval_id": approval_id},
        )
        archive_request = client.post(
            "/experiments/{}/delete".format(experiment["id"]),
            json={"reason": "No longer active."},
        )
        archive_id = archive_request.json()["approval"]["id"]
        client.post(
            "/approvals/{}/decision".format(archive_id),
            json={"approved": True},
        )
        archived = client.post(
            "/experiments/{}/delete".format(experiment["id"]),
            json={"reason": "No longer active.", "approval_id": archive_id},
        )
        runs = client.get("/experiments/{}/runs".format(experiment["id"]))

    assert approval_request.status_code == 200
    assert blocked.status_code == 404
    assert updated.status_code == 200
    assert updated.json()["config"] == {"dataset": "fixture-v2"}
    assert archived.status_code == 200
    assert archived.json()["status"] == "ARCHIVED"
    assert runs.status_code == 200
    assert len(runs.json()) == 1


def test_formal_run_requires_successful_smoke_and_available_gpu(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    project = _project(root)

    with TestClient(create_app(_settings(tmp_path, root)), headers=CLIENT_HEADERS) as client:
        experiment, smoke = _draft(client, project)
        formal_config = {
            "python_path": sys.executable,
            "train_entry": "train.py",
            "gpu_id": 0,
            "seed": 7,
            "run_kind": "formal",
        }
        blocked = client.post(
            "/experiments/{}/runs".format(experiment["id"]),
            json=formal_config,
        )
        client.app.state.database.execute(
            "UPDATE runs SET status = 'SUCCEEDED' WHERE id = ?", (smoke["id"],)
        )
        monkeypatch.setattr(
            "app.experiments.probe_environment",
            lambda *args, **kwargs: {
                "python": {"path": str(Path(sys.executable).resolve())},
                "torch": {"cuda_available": True},
                "gpus": [{"index": 0, "name": "NVIDIA fixture"}],
                "warnings": [],
            },
        )
        allowed = client.post(
            "/experiments/{}/runs".format(experiment["id"]),
            json=formal_config,
        )

    assert blocked.status_code == 409
    assert blocked.json()["error_code"] == "SMOKE_RUN_REQUIRED"
    assert allowed.status_code == 200
    assert allowed.json()["status"] == "PENDING_APPROVAL"
    assert allowed.json()["approval"]["action"] == "submit_run"


@pytest.mark.parametrize(
    ("probe", "error_code"),
    [
        (
            {"torch": {"cuda_available": False}, "gpus": [{"index": 0}]},
            "CUDA_UNAVAILABLE",
        ),
        (
            {"torch": {"cuda_available": True}, "gpus": [{"index": 1}]},
            "GPU_NOT_FOUND",
        ),
    ],
)
def test_formal_run_rejects_unavailable_cuda_or_selected_gpu(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    probe: dict,
    error_code: str,
) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    project = _project(root)

    with TestClient(create_app(_settings(tmp_path, root)), headers=CLIENT_HEADERS) as client:
        experiment, smoke = _draft(client, project)
        client.app.state.database.execute(
            "UPDATE runs SET status = 'SUCCEEDED' WHERE id = ?", (smoke["id"],)
        )
        monkeypatch.setattr("app.experiments.probe_environment", lambda *args, **kwargs: probe)
        response = client.post(
            "/experiments/{}/validate".format(experiment["id"]),
            json={
                "python_path": sys.executable,
                "train_entry": "train.py",
                "gpu_id": 0,
                "seed": 7,
                "run_kind": "formal",
            },
        )

    assert response.status_code == 422
    assert response.json()["error_code"] == error_code
