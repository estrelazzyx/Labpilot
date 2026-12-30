import json
import sys
import threading
import time
from pathlib import Path
from typing import Dict, Tuple

from app.config import Settings
from app.database import Database
from app.experiments import (
    RUN_CANCELLED,
    config_digest,
    create_experiment,
    decide_approval,
    request_approval,
)
from app.runs import create_run_draft, execute_stop, recover_queued_runs
from app.worker import _sample_gpu, execute_run, recover_orphaned_runs


def _settings(tmp_path: Path, root: Path, timeout: int = 5, output: int = 1048576) -> Settings:
    return Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": json.dumps([str(root)]),
            "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
            "LABPILOT_ALLOW_CPU_SMOKE": "true",
            "LABPILOT_RUN_TIMEOUT_SECONDS": str(timeout),
            "LABPILOT_MAX_OUTPUT_BYTES": str(output),
        }
    )


def _draft(tmp_path: Path, source: str) -> Tuple[Database, Settings, Dict[str, object], Path]:
    tmp_path.mkdir(parents=True, exist_ok=True)
    root = tmp_path / "workspace"
    root.mkdir()
    project_root = root / "project"
    project_root.mkdir()
    (project_root / "checkpoints").mkdir()
    (project_root / "train.py").write_text(source, encoding="utf-8")
    settings = _settings(tmp_path, root)
    settings.create_state_dir()
    database = Database(settings.database_path)
    database.initialize()
    profile = {
        "project_id": "project-fixture",
        "name": "fixture",
        "path": str(project_root),
        "framework": "pytorch",
        "train_entries": [],
        "model_files": [],
        "config_files": [],
        "dataset_files": [],
        "checkpoint_dirs": ["checkpoints"],
        "evaluation_files": [],
        "dependency_files": [],
        "scanned_file_count": 1,
        "truncated": False,
        "current_commit": "abc123",
    }
    database.save_project(profile)
    experiment = create_experiment(
        database,
        "project-fixture",
        "worker",
        "Exercise the worker.",
        {"dataset": "fixture-v1", "hyperparameters": {"epochs": 1}},
    )
    draft = create_run_draft(
        database,
        settings,
        str(experiment["id"]),
        {
            "python_path": sys.executable,
            "train_entry": "train.py",
            "command_args": [],
            "gpu_id": -1,
            "seed": 11,
            "environment": {},
            "run_kind": "smoke",
        },
    )
    database.execute(
        "UPDATE runs SET status = 'QUEUED' WHERE id = ?", (draft["id"],)
    )
    return database, settings, draft, project_root


def test_worker_records_metrics_checkpoint_and_success(tmp_path: Path) -> None:
    database, settings, draft, project = _draft(
        tmp_path,
        "from pathlib import Path\n"
        "print('epoch=1 step=2 train_loss=.5 accuracy=.8 gpu_memory_mb=128')\n"
        "Path('checkpoints/model.pt').write_bytes(b'checkpoint')\n",
    )

    exit_code = execute_run(
        database,
        settings.state_dir,
        str(draft["id"]),
        5,
        1048576,
        20,
    )
    run = database.fetch_one("SELECT * FROM runs WHERE id = ?", (draft["id"],))
    metrics = database.fetch_all("SELECT * FROM metrics WHERE run_id = ?", (draft["id"],))
    artifacts = database.fetch_all("SELECT * FROM artifacts WHERE run_id = ?", (draft["id"],))

    assert exit_code == 0
    assert run is not None
    assert run["status"] == "SUCCEEDED"
    assert run["pid"] is not None
    assert run["worker_pid"] is not None
    assert metrics[0]["epoch"] == 1
    assert metrics[0]["accuracy"] == 0.8
    assert metrics[0]["gpu_memory_mb"] == 128
    assert artifacts[0]["path"] == str(project / "checkpoints" / "model.pt")
    assert len(artifacts[0]["sha256"]) == 64


def test_gpu_sampling_records_memory_and_utilization(
    tmp_path: Path, monkeypatch
) -> None:
    database, unused_settings, draft, unused_project = _draft(
        tmp_path,
        "print('unused')\n",
    )

    class Completed:
        returncode = 0
        stdout = "1536, 42\n"

    calls = []

    def fake_run(command, **kwargs):
        calls.append((command, kwargs))
        return Completed()

    monkeypatch.setattr("app.worker.subprocess.run", fake_run)

    assert _sample_gpu(database, str(draft["id"]), 2) is True
    sample = database.fetch_one(
        "SELECT gpu_memory_mb, gpu_utilization_percent FROM metrics WHERE run_id = ?",
        (draft["id"],),
    )

    assert sample is not None
    assert sample["gpu_memory_mb"] == 1536
    assert sample["gpu_utilization_percent"] == 42
    assert calls[0][0] == [
        "nvidia-smi",
        "--id=2",
        "--query-gpu=memory.used,utilization.gpu",
        "--format=csv,noheader,nounits",
    ]
    assert calls[0][1]["shell"] is False


def test_worker_records_gpu_monitor_failure_once(
    tmp_path: Path, monkeypatch
) -> None:
    database, settings, draft, unused_project = _draft(
        tmp_path,
        "import time\ntime.sleep(2)\n",
    )
    database.execute("UPDATE runs SET gpu_id = 0 WHERE id = ?", (draft["id"],))
    attempts = []

    def unavailable(database_arg, run_id, gpu_id):
        attempts.append((run_id, gpu_id))
        return False

    monkeypatch.setattr("app.worker._sample_gpu", unavailable)

    exit_code = execute_run(
        database,
        settings.state_dir,
        str(draft["id"]),
        5,
        1048576,
        20,
    )
    events = database.fetch_all(
        "SELECT event_type FROM events WHERE run_id = ? AND event_type = ?",
        (draft["id"], "GPU_MONITOR_UNAVAILABLE"),
    )

    assert exit_code == 0
    assert attempts == [(str(draft["id"]), 0)]
    assert len(events) == 1


def test_worker_records_process_failure(tmp_path: Path) -> None:
    database, settings, draft, unused_project = _draft(
        tmp_path,
        "import sys\nprint('failed', file=sys.stderr)\nraise SystemExit(3)\n",
    )

    exit_code = execute_run(database, settings.state_dir, str(draft["id"]), 5, 1048576)
    run = database.fetch_one("SELECT * FROM runs WHERE id = ?", (draft["id"],))

    assert exit_code == 3
    assert run is not None
    assert run["status"] == "FAILED"
    assert run["error_type"] == "PROCESS_EXIT"
    assert run["exit_code"] == 3


def test_worker_enforces_timeout_and_output_limit(tmp_path: Path) -> None:
    timeout_db, timeout_settings, timeout_run, unused_project = _draft(
        tmp_path / "timeout",
        "import time\ntime.sleep(10)\n",
    )
    execute_run(timeout_db, timeout_settings.state_dir, str(timeout_run["id"]), 1, 1048576, 20)
    timed_out = timeout_db.fetch_one("SELECT * FROM runs WHERE id = ?", (timeout_run["id"],))

    output_db, output_settings, output_run, unused_project = _draft(
        tmp_path / "output",
        "import sys\nsys.stdout.write('x' * 200000)\nsys.stdout.flush()\nimport time\ntime.sleep(10)\n",
    )
    execute_run(output_db, output_settings.state_dir, str(output_run["id"]), 5, 1024, 20)
    exceeded = output_db.fetch_one("SELECT * FROM runs WHERE id = ?", (output_run["id"],))

    assert timed_out is not None
    assert timed_out["status"] == "TIMEOUT"
    assert timed_out["error_type"] == "TIMEOUT"
    assert exceeded is not None
    assert exceeded["status"] == "FAILED"
    assert exceeded["error_type"] == "OUTPUT_LIMIT"


def test_worker_observes_approved_cancellation(tmp_path: Path) -> None:
    database, settings, draft, unused_project = _draft(
        tmp_path,
        "import time\ntime.sleep(10)\n",
    )
    result = []

    def run_worker() -> None:
        result.append(
            execute_run(database, settings.state_dir, str(draft["id"]), 20, 1048576, 20)
        )

    thread = threading.Thread(target=run_worker)
    thread.start()
    for unused_index in range(100):
        run = database.fetch_one("SELECT * FROM runs WHERE id = ?", (draft["id"],))
        if run is not None and run["status"] == "RUNNING" and run["pid"]:
            break
        time.sleep(0.02)
    reason = "Stop the fixture."
    digest = config_digest({"run_id": draft["id"], "reason": reason})
    approval = request_approval(database, settings, "stop_run", str(draft["id"]), digest)
    decide_approval(database, str(approval["id"]), True, reason)
    stopped = execute_stop(database, str(draft["id"]), str(approval["id"]), reason)
    thread.join(timeout=5)

    assert not thread.is_alive()
    assert stopped["status"] == RUN_CANCELLED
    stored = database.fetch_one("SELECT * FROM runs WHERE id = ?", (draft["id"],))
    assert stored is not None
    assert stored["status"] == RUN_CANCELLED


def test_recovery_marks_lost_running_worker_and_relaunches_queued_run(
    tmp_path: Path,
    monkeypatch,
) -> None:
    database, settings, running, unused_project = _draft(
        tmp_path / "running",
        "print('unused')\n",
    )
    database.execute(
        "UPDATE runs SET status = 'RUNNING', worker_pid = 99999999 WHERE id = ?",
        (running["id"],),
    )

    recovered = recover_orphaned_runs(database)
    lost = database.fetch_one("SELECT * FROM runs WHERE id = ?", (running["id"],))

    queued_database, queued_settings, queued, unused_project = _draft(
        tmp_path / "queued",
        "print('unused')\n",
    )
    monkeypatch.setattr("app.runs.pid_exists", lambda pid: False)
    monkeypatch.setattr("app.runs.launch_worker", lambda settings, run_id: 4321)
    relaunched = recover_queued_runs(queued_database, queued_settings)
    stored = queued_database.fetch_one("SELECT * FROM runs WHERE id = ?", (queued["id"],))

    assert recovered == 1
    assert lost is not None
    assert lost["status"] == "FAILED"
    assert lost["error_type"] == "WORKER_LOST"
    assert relaunched == 1
    assert stored is not None
    assert stored["status"] == "QUEUED"
    assert stored["worker_pid"] == 4321
