import argparse
import csv
import hashlib
import json
import os
import subprocess
import signal
import sys
import threading
import time
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set, Tuple

from .analysis import parse_training_log
from .database import Database
from .experiments import (
    RUN_CANCELLED,
    RUN_FAILED,
    RUN_QUEUED,
    RUN_RUNNING,
    RUN_SUCCEEDED,
    RUN_TIMEOUT,
    canonical_json,
    new_id,
    utc_now,
)
from .processes import pid_exists


CHECKPOINT_SUFFIXES = {".bin", ".ckpt", ".pt", ".pth", ".safetensors"}
PASSTHROUGH_ENV_KEYS = {
    "COMSPEC",
    "HOME",
    "LANG",
    "LC_ALL",
    "LD_LIBRARY_PATH",
    "PATH",
    "PATHEXT",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
    "WINDIR",
}


def _safe_environment(run: Dict[str, object], run_directory: Path) -> Dict[str, str]:
    environment = {
        key: value
        for key, value in os.environ.items()
        if key.upper() in PASSTHROUGH_ENV_KEYS
    }
    environment.update(json.loads(str(run["env_json"])))
    environment["PYTHONUNBUFFERED"] = "1"
    environment["PYTHONHASHSEED"] = str(run["seed"])
    environment["LABPILOT_RUN_ID"] = str(run["id"])
    environment["LABPILOT_RUN_DIR"] = str(run_directory)
    if int(run["gpu_id"]) >= 0:
        environment["CUDA_VISIBLE_DEVICES"] = str(run["gpu_id"])
    return environment


def _checkpoint_snapshot(roots: Iterable[Path], limit: int = 5000) -> Dict[str, Tuple[int, int]]:
    snapshot: Dict[str, Tuple[int, int]] = {}
    for root in roots:
        if not root.is_dir():
            continue
        for directory, names, files in os.walk(root, followlinks=False):
            names[:] = [name for name in names if not (Path(directory) / name).is_symlink()]
            for name in files:
                path = Path(directory) / name
                if path.is_symlink() or path.suffix.lower() not in CHECKPOINT_SUFFIXES:
                    continue
                try:
                    stat = path.stat()
                except OSError:
                    continue
                snapshot[str(path.resolve())] = (stat.st_mtime_ns, stat.st_size)
                if len(snapshot) >= limit:
                    return snapshot
    return snapshot


def _checkpoint_roots(database: Database, run: Dict[str, object], run_directory: Path) -> List[Path]:
    experiment = database.fetch_one(
        "SELECT project_id FROM experiments WHERE id = ?", (run["experiment_id"],)
    )
    roots = [run_directory]
    if experiment is None:
        return roots
    project = database.get_project(str(experiment["project_id"]))
    if project is None:
        return roots
    project_root = Path(str(project["path"]))
    for relative in project.get("checkpoint_dirs", []):
        candidate = project_root / str(relative)
        if candidate.is_dir() and not candidate.is_symlink():
            roots.append(candidate)
    return roots


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _register_checkpoints(
    database: Database,
    run_id: str,
    before: Dict[str, Tuple[int, int]],
    after: Dict[str, Tuple[int, int]],
) -> Optional[str]:
    newest: Optional[Tuple[int, str]] = None
    for path_string, state in after.items():
        if before.get(path_string) == state:
            continue
        path = Path(path_string)
        try:
            digest = _sha256(path)
        except OSError:
            continue
        artifact_id = new_id("artifact")
        database.execute(
            """
            INSERT INTO artifacts (id, run_id, type, path, size_bytes, sha256)
            VALUES (?, ?, 'checkpoint', ?, ?, ?)
            """,
            (artifact_id, run_id, path_string, state[1], digest),
        )
        if newest is None or state[0] > newest[0]:
            newest = (state[0], path_string)
    return newest[1] if newest else None


def _copy_stream(
    source: object,
    destination: object,
    budget: Dict[str, int],
    budget_lock: threading.Lock,
    output_exceeded: threading.Event,
) -> None:
    while True:
        data = source.read(64 * 1024)
        if not data:
            break
        with budget_lock:
            remaining = max(0, budget["limit"] - budget["written"])
            accepted = data[:remaining]
            budget["written"] += len(accepted)
            if len(accepted) < len(data):
                output_exceeded.set()
        if accepted:
            destination.write(accepted)
            destination.flush()


def _terminate(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                check=False,
                capture_output=True,
                shell=False,
                timeout=10,
            )
        else:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait(timeout=10)
    except (OSError, subprocess.SubprocessError):
        try:
            process.kill()
        except OSError:
            pass


def _insert_metrics(
    database: Database,
    run_id: str,
    stdout_path: Path,
    seen_bytes: int,
    final: bool = False,
) -> int:
    """Parse only complete metric lines; return the consumed byte offset.

    A trailing chunk without a newline may still be written by the training
    process, so it is left unconsumed until the run finishes (final=True).
    """
    try:
        raw = stdout_path.read_bytes()
    except OSError:
        return seen_bytes
    if len(raw) <= seen_bytes:
        return seen_bytes
    fresh = raw[seen_bytes:]
    if not fresh.endswith(b"\n"):
        if not final:
            newline = fresh.rfind(b"\n")
            if newline == -1:
                return seen_bytes
            fresh = fresh[: newline + 1]
        else:
            fresh += b"\n"
    consumed = seen_bytes + len(fresh)
    base_line = raw[:seen_bytes].count(b"\n")
    parsed_lines = parse_training_log(fresh.decode("utf-8", errors="replace"))
    for parsed_line in parsed_lines:
        metric = parsed_line["metrics"]
        database.execute(
            """
            INSERT INTO metrics (
                run_id, epoch, step, train_loss, val_loss, accuracy,
                precision, recall, f1, learning_rate, gpu_memory_mb,
                raw_line_number, recorded_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                run_id,
                metric.get("epoch"),
                metric.get("step"),
                metric.get("train_loss"),
                metric.get("val_loss"),
                metric.get("accuracy"),
                metric.get("precision"),
                metric.get("recall"),
                metric.get("f1"),
                metric.get("learning_rate"),
                metric.get("gpu_memory_mb"),
                int(parsed_line["line_number"]) + base_line,
                parsed_line.get("timestamp") or utc_now(),
            ),
        )
    return consumed


def _sample_gpu(database: Database, run_id: str, gpu_id: int) -> bool:
    try:
        completed = subprocess.run(
            [
                "nvidia-smi",
                "--id={}".format(gpu_id),
                "--query-gpu=memory.used,utilization.gpu",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            check=False,
            shell=False,
            text=True,
            timeout=5,
        )
        if completed.returncode != 0:
            return False
        rows = list(csv.reader(completed.stdout.splitlines(), skipinitialspace=True))
        if len(rows) != 1 or len(rows[0]) != 2:
            return False
        memory_mb = int(rows[0][0].strip())
        utilization = int(rows[0][1].strip())
    except (FileNotFoundError, OSError, subprocess.SubprocessError, ValueError):
        return False
    database.execute(
        """
        INSERT INTO metrics (run_id, gpu_memory_mb, gpu_utilization_percent)
        VALUES (?, ?, ?)
        """,
        (run_id, memory_mb, utilization),
    )
    return True


def execute_run(
    database: Database,
    state_dir: Path,
    run_id: str,
    timeout_seconds: int,
    max_output_bytes: int,
    poll_interval_ms: int = 100,
) -> int:
    with database.transaction() as connection:
        row = connection.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
        if row is None:
            raise RuntimeError("run not found")
        if row["status"] != RUN_QUEUED:
            return 0
        connection.execute(
            """
            UPDATE runs SET status = ?, worker_pid = ?, start_time = ?,
                updated_at = CURRENT_TIMESTAMP WHERE id = ?
            """,
            (RUN_RUNNING, os.getpid(), utc_now(), run_id),
        )
        connection.execute(
            "INSERT INTO events (run_id, event_type, payload_json) VALUES (?, ?, ?)",
            (run_id, "RUN_STARTED", canonical_json({"worker_pid": os.getpid()})),
        )
        run = dict(row)

    run_directory = state_dir / "runs" / run_id
    run_directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stdout_path = Path(str(run["stdout_path"]))
    stderr_path = Path(str(run["stderr_path"]))
    command = json.loads(str(run["command_json"]))
    checkpoint_roots = _checkpoint_roots(database, run, run_directory)
    checkpoints_before = _checkpoint_snapshot(checkpoint_roots)
    environment = _safe_environment(run, run_directory)
    popen_kwargs = {
        "args": command,
        "cwd": str(run["working_directory"]),
        "env": environment,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "shell": False,
        "bufsize": 0,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        popen_kwargs["start_new_session"] = True

    started = time.monotonic()
    seen_bytes = 0
    output_exceeded = threading.Event()
    output_budget = {"limit": max_output_bytes, "written": 0}
    output_budget_lock = threading.Lock()
    try:
        process = subprocess.Popen(**popen_kwargs)
    except OSError as error:
        database.execute(
            """
            UPDATE runs SET status = ?, end_time = ?, exit_code = ?,
                error_type = 'PROCESS_SPAWN', error_message = ?,
                updated_at = CURRENT_TIMESTAMP WHERE id = ?
            """,
            (RUN_FAILED, utc_now(), -1, str(error), run_id),
        )
        database.execute(
            "INSERT INTO events (run_id, event_type, payload_json) VALUES (?, ?, ?)",
            (
                run_id,
                "RUN_FINISHED",
                canonical_json({"status": RUN_FAILED, "error_type": "PROCESS_SPAWN"}),
            ),
        )
        return -1
    database.execute("UPDATE runs SET pid = ? WHERE id = ?", (process.pid, run_id))
    with stdout_path.open("wb") as stdout_file, stderr_path.open("wb") as stderr_file:
        stdout_thread = threading.Thread(
            target=_copy_stream,
            args=(
                process.stdout,
                stdout_file,
                output_budget,
                output_budget_lock,
                output_exceeded,
            ),
            daemon=True,
        )
        stderr_thread = threading.Thread(
            target=_copy_stream,
            args=(
                process.stderr,
                stderr_file,
                output_budget,
                output_budget_lock,
                output_exceeded,
            ),
            daemon=True,
        )
        stdout_thread.start()
        stderr_thread.start()
        timed_out = False
        cancelled = False
        gpu_monitor_available = True
        gpu_warning_recorded = False
        last_gpu_sample = 0.0
        while process.poll() is None:
            time.sleep(poll_interval_ms / 1000.0)
            seen_bytes = _insert_metrics(database, run_id, stdout_path, seen_bytes)
            now = time.monotonic()
            if int(run["gpu_id"]) >= 0 and gpu_monitor_available and now - last_gpu_sample >= 1.0:
                gpu_monitor_available = _sample_gpu(database, run_id, int(run["gpu_id"]))
                last_gpu_sample = now
                if not gpu_monitor_available and not gpu_warning_recorded:
                    database.execute(
                        "INSERT INTO events (run_id, event_type, payload_json) VALUES (?, ?, ?)",
                        (
                            run_id,
                            "GPU_MONITOR_UNAVAILABLE",
                            canonical_json({"gpu_id": int(run["gpu_id"])}),
                        ),
                    )
                    gpu_warning_recorded = True
            current = database.fetch_one("SELECT status FROM runs WHERE id = ?", (run_id,))
            if current is not None and current["status"] == RUN_CANCELLED:
                cancelled = True
                _terminate(process)
                break
            if time.monotonic() - started > timeout_seconds:
                timed_out = True
                _terminate(process)
                break
            if output_exceeded.is_set():
                _terminate(process)
                break
        stdout_thread.join(timeout=5)
        stderr_thread.join(timeout=5)

    seen_bytes = _insert_metrics(
        database, run_id, stdout_path, seen_bytes, final=True
    )
    exit_code = process.poll()
    if exit_code is None:
        exit_code = -1
    current = database.fetch_one("SELECT status FROM runs WHERE id = ?", (run_id,))
    if current is not None and current["status"] == RUN_CANCELLED:
        cancelled = True
    if cancelled:
        return int(exit_code)
    if timed_out:
        status = RUN_TIMEOUT
        error_type = "TIMEOUT"
        error_message = "Run exceeded the configured timeout."
    elif output_exceeded.is_set():
        status = RUN_FAILED
        error_type = "OUTPUT_LIMIT"
        error_message = "Run exceeded the configured output limit."
    elif exit_code == 0:
        status = RUN_SUCCEEDED
        error_type = None
        error_message = None
    else:
        status = RUN_FAILED
        error_type = "PROCESS_EXIT"
        error_message = "Training process exited with code {}.".format(exit_code)

    checkpoints_after = _checkpoint_snapshot(checkpoint_roots)
    checkpoint_path = _register_checkpoints(
        database, run_id, checkpoints_before, checkpoints_after
    )
    database.execute(
        """
        UPDATE runs SET status = ?, end_time = ?, exit_code = ?, error_type = ?,
            error_message = ?, checkpoint_path = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        """,
        (
            status,
            utc_now(),
            exit_code,
            error_type,
            error_message,
            checkpoint_path,
            run_id,
        ),
    )
    database.execute(
        "INSERT INTO events (run_id, event_type, payload_json) VALUES (?, ?, ?)",
        (
            run_id,
            "RUN_FINISHED",
            canonical_json(
                {"status": status, "exit_code": exit_code, "checkpoint": checkpoint_path}
            ),
        ),
    )
    return int(exit_code)


def recover_orphaned_runs(database: Database) -> int:
    rows = database.fetch_all("SELECT id, worker_pid FROM runs WHERE status = ?", (RUN_RUNNING,))
    recovered = 0
    for row in rows:
        worker_pid = row["worker_pid"]
        if worker_pid and pid_exists(int(worker_pid)):
            continue
        database.execute(
            """
            UPDATE runs SET status = ?, error_type = 'WORKER_LOST',
                error_message = 'The worker process is no longer running.',
                end_time = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
            """,
            (RUN_FAILED, utc_now(), row["id"]),
        )
        recovered += 1
    return recovered


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--database", required=True)
    parser.add_argument("--state-dir", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--timeout", required=True, type=int)
    parser.add_argument("--max-output-bytes", required=True, type=int)
    parser.add_argument("--poll-interval-ms", default=100, type=int)
    arguments = parser.parse_args()
    database = Database(Path(arguments.database))
    database.initialize()
    raise SystemExit(
        execute_run(
            database,
            Path(arguments.state_dir),
            arguments.run_id,
            arguments.timeout,
            arguments.max_output_bytes,
            arguments.poll_interval_ms,
        )
    )


if __name__ == "__main__":
    main()
