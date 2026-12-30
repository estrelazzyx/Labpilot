import hashlib
import os
import stat
from datetime import datetime
from pathlib import Path
from typing import Tuple

from fastapi import APIRouter, Request

from ..errors import ApiError
from ..experiments import get_experiment, new_id
from ..reports import generate_report
from ..runs import get_run, list_run_metrics
from ..schemas import GenerateReportRequest


router = APIRouter(prefix="/reports", tags=["reports"])


def _read_persisted_report(
    report_id: str, artifact: dict, report_root: Path
) -> Tuple[str, str, int]:
    expected = report_root / "{}.md".format(report_id)
    stored = Path(str(artifact["path"]))
    if stored != expected:
        raise ApiError(
            "REPORT_PATH_INVALID",
            "The stored report path is invalid.",
            500,
            {"report_id": report_id},
        )
    try:
        root_metadata = os.lstat(str(report_root))
        file_metadata = os.lstat(str(stored))
        if stat.S_ISLNK(root_metadata.st_mode) or not stat.S_ISDIR(root_metadata.st_mode):
            raise OSError("report root is not an ordinary directory")
        if stat.S_ISLNK(file_metadata.st_mode) or not stat.S_ISREG(file_metadata.st_mode):
            raise OSError("report is not an ordinary file")
        if stored.resolve(strict=True).parent != report_root.resolve(strict=True):
            raise OSError("report escaped its storage directory")
        descriptor = os.open(str(stored), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError as error:
        raise ApiError(
            "REPORT_FILE_INVALID",
            "The stored report is not a trusted regular file.",
            500,
            {"report_id": report_id},
        ) from error

    try:
        opened = os.fstat(descriptor)
        if (
            not stat.S_ISREG(opened.st_mode)
            or file_metadata.st_dev != opened.st_dev
            or file_metadata.st_ino != opened.st_ino
        ):
            raise ApiError(
                "REPORT_FILE_CHANGED",
                "The stored report changed while it was being opened.",
                409,
                {"report_id": report_id},
            )
        chunks = []
        while True:
            chunk = os.read(descriptor, 1024 * 1024)
            if not chunk:
                break
            chunks.append(chunk)
    finally:
        os.close(descriptor)

    raw = b"".join(chunks)
    digest = hashlib.sha256(raw).hexdigest()
    if len(raw) != artifact["size_bytes"] or digest != artifact["sha256"]:
        raise ApiError(
            "REPORT_INTEGRITY_FAILED",
            "The stored report no longer matches its recorded digest.",
            409,
            {
                "report_id": report_id,
                "expected_sha256": artifact["sha256"],
                "actual_sha256": digest,
            },
        )
    try:
        markdown = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ApiError(
            "REPORT_ENCODING_INVALID",
            "The stored report is not valid UTF-8.",
            409,
            {"report_id": report_id},
        ) from error
    return markdown, digest, len(raw)


def _duration_seconds(run: dict) -> object:
    if not run["start_time"] or not run["end_time"]:
        return None
    try:
        started = datetime.fromisoformat(str(run["start_time"]))
        ended = datetime.fromisoformat(str(run["end_time"]))
    except ValueError:
        return None
    return round((ended - started).total_seconds(), 3)


def _run_metrics(database: object, run: dict) -> dict:
    rows = list_run_metrics(database, str(run["id"]))
    latest = dict(rows[-1]) if rows else {}
    accuracies = [row for row in rows if row["accuracy"] is not None]
    best = max(accuracies, key=lambda row: float(row["accuracy"])) if accuracies else {}
    gpu_samples = [
        int(row["gpu_memory_mb"]) for row in rows if row["gpu_memory_mb"] is not None
    ]
    return {
        "status": run["status"],
        "latest": latest,
        "best_epoch": best.get("epoch"),
        "best_accuracy": best.get("accuracy"),
        "max_gpu_memory_mb": max(gpu_samples) if gpu_samples else None,
    }


@router.post("/generate")
def generate(request: Request, payload: GenerateReportRequest) -> dict:
    database = request.app.state.database
    runs = [get_run(database, run_id) for run_id in payload.run_ids]
    experiments = [get_experiment(database, str(run["experiment_id"])) for run in runs]
    projects = [database.get_project(str(experiment["project_id"])) for experiment in experiments]
    metrics = {
        str(run["id"]): _run_metrics(database, run)
        for run in runs
    }
    snapshots = {
        str(run["id"]): run["metadata"].get("environment_snapshot")
        for run in runs
    }
    facts = {
        "goal": [experiment["objective"] for experiment in experiments],
        "project": projects[0] if len(projects) == 1 else projects,
        "commit": [project.get("current_commit") if project else None for project in projects],
        "environment": {
            "hardware": {
                run_id: snapshot.get("gpus", [])
                if isinstance(snapshot, dict)
                else None
                for run_id, snapshot in snapshots.items()
            },
            "software": {
                run_id: {
                    "python": snapshot.get("python"),
                    "torch": snapshot.get("torch"),
                }
                if isinstance(snapshot, dict)
                else None
                for run_id, snapshot in snapshots.items()
            },
        },
        "parameters": {
            str(run["id"]): {
                "seed": run["seed"],
                "gpu_id": run["gpu_id"],
                "environment": run["environment"],
                "experiment_config": experiment["config"],
            }
            for run, experiment in zip(runs, experiments)
        },
        "dataset": {
            str(run["id"]): run["metadata"].get("dataset") for run in runs
        },
        "metrics": metrics,
        "best_epoch": {
            run_id: value["best_epoch"] for run_id, value in metrics.items()
        },
        "best_accuracy": {
            run_id: value["best_accuracy"] for run_id, value in metrics.items()
        },
        "duration_seconds": {
            str(run["id"]): _duration_seconds(run) for run in runs
        },
        "max_gpu_memory_mb": {
            run_id: value["max_gpu_memory_mb"] for run_id, value in metrics.items()
        },
        "exceptions": {
            str(run["id"]): {
                "error_type": run["error_type"],
                "error_message": run["error_message"],
                "exit_code": run["exit_code"],
            }
            for run in runs
            if run["error_type"] or run["error_message"]
        },
        "checkpoint": {
            str(run["id"]): run["checkpoint_path"] for run in runs
        },
        "argv": {str(run["id"]): run["command"] for run in runs},
        "conclusion": {
            str(run["id"]): "Recorded status: {}".format(run["status"])
            for run in runs
        },
        "limitations": [
            "The report contains only facts recorded by LabPilot."
        ],
    }
    markdown = generate_report(facts)
    if payload.title:
        markdown = "# {}\n{}".format(payload.title, markdown[len("# 实验报告"):])

    report_id = new_id("report")
    report_path = request.app.state.settings.state_dir / "reports" / "{}.md".format(report_id)
    temporary = report_path.with_suffix(".tmp")
    temporary.write_text(markdown, encoding="utf-8")
    os.chmod(temporary, 0o600)
    temporary.replace(report_path)
    digest = hashlib.sha256(markdown.encode("utf-8")).hexdigest()
    database.execute(
        """
        INSERT INTO artifacts (id, run_id, type, path, size_bytes, sha256)
        VALUES (?, ?, 'report', ?, ?, ?)
        """,
        (report_id, runs[0]["id"], str(report_path), report_path.stat().st_size, digest),
    )
    return {
        "report_id": report_id,
        "run_ids": payload.run_ids,
        "path": str(report_path),
        "sha256": digest,
        "markdown": markdown,
    }


@router.get("/{report_id}")
def get(request: Request, report_id: str) -> dict:
    artifact = request.app.state.database.fetch_one(
        "SELECT * FROM artifacts WHERE id = ? AND type = 'report'",
        (report_id,),
    )
    if artifact is None:
        raise ApiError("REPORT_NOT_FOUND", "The requested report was not found.", 404)
    report_root = request.app.state.settings.state_dir / "reports"
    markdown, digest, size_bytes = _read_persisted_report(
        report_id, artifact, report_root
    )
    verified_artifact = dict(artifact)
    verified_artifact["sha256"] = digest
    verified_artifact["size_bytes"] = size_bytes
    return {"artifact": verified_artifact, "markdown": markdown}
