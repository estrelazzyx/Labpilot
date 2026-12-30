import hashlib
import json
import os
import signal
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Mapping, Optional, Sequence

from .config import Settings
from .database import Database
from .errors import ApiError
from .environment import probe_environment
from .experiments import (
    RUN_CANCELLED,
    RUN_PENDING_APPROVAL,
    RUN_QUEUED,
    RUN_RUNNING,
    TERMINAL_RUN_STATUSES,
    canonical_json,
    config_digest,
    consume_approval,
    get_experiment,
    new_id,
    request_approval,
    utc_now,
    validate_experiment,
)
from .processes import pid_exists


def _run_directory(settings: Settings, run_id: str) -> Path:
    directory = settings.state_dir / "runs" / run_id
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    return directory


def _require_successful_smoke(database: Database, experiment_id: str) -> None:
    rows = database.fetch_all(
        "SELECT status, metadata_json FROM runs WHERE experiment_id = ? ORDER BY created_at",
        (experiment_id,),
    )
    for row in rows:
        try:
            metadata = json.loads(str(row["metadata_json"]))
        except (TypeError, ValueError):
            continue
        if row["status"] == "SUCCEEDED" and metadata.get("run_kind") == "smoke":
            return
    raise ApiError(
        "SMOKE_RUN_REQUIRED",
        "A successful smoke run is required before formal training.",
        409,
        {"experiment_id": experiment_id},
        "Complete and review a smoke run for this experiment first.",
    )


def _approval_summary(normalized: Mapping[str, object]) -> Dict[str, object]:
    return {
        "run_kind": normalized["run_kind"],
        "python_path": normalized["python_path"],
        "train_entry": normalized["train_entry"],
        "command_args": normalized["command_args"],
        "gpu_id": normalized["gpu_id"],
        "seed": normalized["seed"],
        "environment": normalized["environment"],
    }


def create_run_draft(
    database: Database,
    settings: Settings,
    experiment_id: str,
    run_config: Dict[str, object],
) -> Dict[str, object]:
    experiment = get_experiment(database, experiment_id)
    if run_config.get("run_kind", "formal") == "formal":
        _require_successful_smoke(database, experiment_id)
    validation = validate_experiment(database, settings, experiment_id, run_config)
    normalized = dict(validation["normalized_config"])
    environment_snapshot = validation["environment_snapshot"]
    database.execute(
        """
        UPDATE experiments
        SET validation_digest = ?, status = 'VALIDATED',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        """,
        (validation["validation_digest"], experiment_id),
    )
    run_id = new_id("run")
    run_directory = _run_directory(settings, run_id)
    action = "submit_run"
    bound = {
        "run_id": run_id,
        "experiment_id": experiment_id,
        "config": normalized,
    }
    digest = config_digest(bound)
    approval = request_approval(database, settings, action, run_id, digest)
    command = [
        str(normalized["python_path"]),
        str(normalized["train_entry"]),
    ] + list(normalized["command_args"])
    project = database.get_project(str(experiment["project_id"])) or {}
    experiment_config = experiment.get("config", {})
    plan = experiment_config if isinstance(experiment_config, dict) else {}
    if environment_snapshot is None:
        try:
            environment_snapshot = probe_environment(
                str(normalized["python_path"]),
                settings.allowed_python_executables,
                gpu_index=int(normalized["gpu_id"])
                if int(normalized["gpu_id"]) >= 0
                else None,
                timeout_seconds=5,
            )
        except ValueError:
            environment_snapshot = {
                "python": {"path": normalized["python_path"], "version": None},
                "torch": {},
                "gpus": [],
                "warnings": [
                    {
                        "code": "ENVIRONMENT_SNAPSHOT_FAILED",
                        "source": "run_draft",
                        "message": "The environment snapshot could not be recorded.",
                    }
                ],
            }
    metadata = {
        "run_kind": normalized["run_kind"],
        "approval_digest": digest,
        "validation_digest": validation["validation_digest"],
        "code_version": project.get("current_commit"),
        "dataset": plan.get("dataset"),
        "seed": normalized["seed"],
        "hyperparameters": plan.get("hyperparameters", plan.get("parameters")),
        "environment_snapshot": environment_snapshot,
    }
    database.execute(
        """
        INSERT INTO runs (
            id, experiment_id, status, command_json, working_directory,
            python_path, train_entry, gpu_id, seed, env_json, metadata_json,
            approval_id, stdout_path, stderr_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            run_id,
            experiment_id,
            RUN_PENDING_APPROVAL,
            canonical_json(command),
            normalized["project_root"],
            normalized["python_path"],
            normalized["train_entry"],
            normalized["gpu_id"],
            normalized["seed"],
            canonical_json(normalized["environment"]),
            canonical_json(metadata),
            approval["id"],
            str(run_directory / "stdout.log"),
            str(run_directory / "stderr.log"),
        ),
    )
    add_event(database, run_id, "RUN_CREATED", {"status": RUN_PENDING_APPROVAL})
    result = get_run(database, run_id)
    result["approval"] = approval
    result["approval_summary"] = _approval_summary(normalized)
    return result


def submit_run(
    database: Database,
    settings: Settings,
    run_id: str,
    approval_id: str,
) -> Dict[str, object]:
    with database.transaction() as connection:
        row = connection.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
        if row is None:
            raise ApiError("RUN_NOT_FOUND", "The requested run was not found.", 404)
        if row["status"] != RUN_PENDING_APPROVAL:
            raise ApiError(
                "RUN_NOT_PENDING_APPROVAL",
                "The run is not waiting for approval.",
                409,
                {"run_id": run_id, "status": row["status"]},
            )
        experiment_status = connection.execute(
            "SELECT status FROM experiments WHERE id = ?", (row["experiment_id"],)
        ).fetchone()
        if experiment_status is not None and experiment_status["status"] == "ARCHIVED":
            raise ApiError(
                "EXPERIMENT_ARCHIVED",
                "The experiment is archived; its runs cannot be submitted.",
                409,
                {"run_id": run_id},
                "Restore the experiment or create a new one.",
            )
        metadata = json.loads(row["metadata_json"])
        consume_approval(
            connection,
            approval_id,
            "submit_run",
            run_id,
            str(metadata["approval_digest"]),
        )
        connection.execute(
            "UPDATE runs SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (RUN_QUEUED, run_id),
        )
        connection.execute(
            "INSERT INTO events (run_id, event_type, payload_json) VALUES (?, ?, ?)",
            (run_id, "RUN_QUEUED", canonical_json({"status": RUN_QUEUED})),
        )
    try:
        worker_pid = launch_worker(settings, run_id)
    except OSError as error:
        database.execute(
            """
            UPDATE runs SET status = 'FAILED', error_type = 'WORKER_LAUNCH',
                error_message = ?, end_time = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (str(error), utc_now(), run_id),
        )
        add_event(
            database,
            run_id,
            "WORKER_LAUNCH_FAILED",
            {"message": str(error)},
        )
        raise ApiError(
            "WORKER_LAUNCH_FAILED",
            "The training worker could not be started.",
            500,
            {"run_id": run_id},
            "Check the LabPilot Python installation and state directory permissions.",
        ) from error
    database.execute(
        "UPDATE runs SET worker_pid = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        (worker_pid, run_id),
    )
    return get_run(database, run_id)


def launch_worker(settings: Settings, run_id: str) -> int:
    run_directory = _run_directory(settings, run_id)
    worker_log = (run_directory / "worker.log").open("ab")
    command = [
        sys.executable,
        "-m",
        "app.worker",
        "--database",
        str(settings.database_path),
        "--state-dir",
        str(settings.state_dir),
        "--run-id",
        run_id,
        "--timeout",
        str(settings.run_timeout_seconds),
        "--max-output-bytes",
        str(settings.max_output_bytes),
        "--poll-interval-ms",
        str(settings.worker_poll_interval_ms),
    ]
    kwargs = {
        "stdin": subprocess.DEVNULL,
        "stdout": worker_log,
        "stderr": subprocess.STDOUT,
        "close_fds": True,
        "cwd": str(Path(__file__).resolve().parents[1]),
        "env": dict(os.environ),
    }
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
    else:
        kwargs["start_new_session"] = True
    try:
        process = subprocess.Popen(command, **kwargs)
    finally:
        worker_log.close()
    return process.pid


def add_event(database: Database, run_id: Optional[str], event_type: str, payload: object) -> None:
    database.execute(
        "INSERT INTO events (run_id, event_type, payload_json) VALUES (?, ?, ?)",
        (run_id, event_type, canonical_json(payload)),
    )


def _decode_run(row: Dict[str, object]) -> Dict[str, object]:
    decoded = dict(row)
    decoded["command"] = json.loads(str(decoded.pop("command_json")))
    decoded["environment"] = json.loads(str(decoded.pop("env_json")))
    decoded["metadata"] = json.loads(str(decoded.pop("metadata_json")))
    return decoded


def get_run(database: Database, run_id: str) -> Dict[str, object]:
    row = database.fetch_one("SELECT * FROM runs WHERE id = ?", (run_id,))
    if row is None:
        raise ApiError(
            "RUN_NOT_FOUND",
            "The requested run was not found.",
            404,
            {"run_id": run_id},
        )
    return _decode_run(row)


def list_run_metrics(database: Database, run_id: str) -> List[Dict[str, object]]:
    return database.fetch_all("SELECT * FROM metrics WHERE run_id = ? ORDER BY id", (run_id,))


def list_run_events(database: Database, run_id: str) -> List[Dict[str, object]]:
    rows = database.fetch_all("SELECT * FROM events WHERE run_id = ? ORDER BY id", (run_id,))
    for row in rows:
        row["payload"] = json.loads(str(row.pop("payload_json")))
    return rows


def tail_logs(database: Database, run_id: str, lines: int) -> Dict[str, object]:
    run = get_run(database, run_id)
    return {
        "run_id": run_id,
        "status": run["status"],
        "stdout": _tail(Path(str(run["stdout_path"])), lines),
        "stderr": _tail(Path(str(run["stderr_path"])), lines),
        "metrics": list_run_metrics(database, run_id)[-100:],
    }


def _tail(path: Path, lines: int) -> List[str]:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as stream:
            return stream.readlines()[-lines:]
    except FileNotFoundError:
        return []


def stop_run(database: Database, settings: Settings, run_id: str, reason: str) -> Dict[str, object]:
    run = get_run(database, run_id)
    if run["status"] in TERMINAL_RUN_STATUSES:
        return run
    stop_digest = config_digest({"run_id": run_id, "reason": reason})
    approval = request_approval(database, settings, "stop_run", run_id, stop_digest)
    return {"run": run, "approval": approval, "stop_digest": stop_digest}


def execute_stop(
    database: Database,
    run_id: str,
    approval_id: str,
    reason: str,
) -> Dict[str, object]:
    digest = config_digest({"run_id": run_id, "reason": reason})
    with database.transaction() as connection:
        row = connection.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
        if row is None:
            raise ApiError("RUN_NOT_FOUND", "The requested run was not found.", 404)
        if row["status"] in TERMINAL_RUN_STATUSES:
            return _decode_run(dict(row))
        consume_approval(connection, approval_id, "stop_run", run_id, digest)
        connection.execute(
            """
            UPDATE runs SET status = ?, error_type = 'USER_STOPPED',
                error_message = ?, end_time = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (RUN_CANCELLED, reason, utc_now(), run_id),
        )
        connection.execute(
            "INSERT INTO events (run_id, event_type, payload_json) VALUES (?, ?, ?)",
            (run_id, "RUN_CANCELLED", canonical_json({"reason": reason})),
        )
        pid = row["pid"]
    if pid:
        terminate_process_tree(int(pid))
    return get_run(database, run_id)


def terminate_process_tree(pid: int) -> None:
    if pid <= 0:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                check=False,
                capture_output=True,
                shell=False,
                timeout=10,
            )
        else:
            os.killpg(pid, signal.SIGTERM)
    except (OSError, subprocess.SubprocessError):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass


def recover_queued_runs(database: Database, settings: Settings) -> int:
    rows = database.fetch_all(
        "SELECT id, worker_pid FROM runs WHERE status = ?", (RUN_QUEUED,)
    )
    recovered = 0
    for row in rows:
        worker_pid = row["worker_pid"]
        if worker_pid and pid_exists(int(worker_pid)):
            continue
        try:
            pid = launch_worker(settings, str(row["id"]))
        except OSError as error:
            database.execute(
                """
                UPDATE runs SET status = 'FAILED', error_type = 'WORKER_LAUNCH',
                    error_message = ?, end_time = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND status = ?
                """,
                (str(error), utc_now(), row["id"], RUN_QUEUED),
            )
            continue
        database.execute(
            "UPDATE runs SET worker_pid = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (pid, row["id"]),
        )
        recovered += 1
    return recovered


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
