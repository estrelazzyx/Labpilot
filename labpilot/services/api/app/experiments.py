import hashlib
import json
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from .config import Settings
from .database import Database
from .environment import probe_environment
from .errors import ApiError


APPROVAL_PENDING = "PENDING"
APPROVAL_APPROVED = "APPROVED"
APPROVAL_REJECTED = "REJECTED"
APPROVAL_EXPIRED = "EXPIRED"
RUN_PENDING_APPROVAL = "PENDING_APPROVAL"
RUN_QUEUED = "QUEUED"
RUN_RUNNING = "RUNNING"
RUN_SUCCEEDED = "SUCCEEDED"
RUN_FAILED = "FAILED"
RUN_CANCELLED = "CANCELLED"
RUN_TIMEOUT = "TIMEOUT"
TERMINAL_RUN_STATUSES = {
    RUN_SUCCEEDED,
    RUN_FAILED,
    RUN_CANCELLED,
    RUN_TIMEOUT,
}
ALLOWED_ENV_KEYS = {
    "CUDA_VISIBLE_DEVICES",
    "CUBLAS_WORKSPACE_CONFIG",
    "HF_HOME",
    "MLFLOW_TRACKING_URI",
    "OMP_NUM_THREADS",
    "PYTHONHASHSEED",
    "TOKENIZERS_PARALLELISM",
    "TORCH_HOME",
}
SECRET_PATTERN = re.compile(r"(SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY)", re.IGNORECASE)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value)


def new_id(prefix: str) -> str:
    return "{}_{}".format(prefix, uuid.uuid4().hex)


def canonical_json(value: object) -> str:
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"))


def config_digest(value: object) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def resolve_project(database: Database, settings: Settings, project_id: str) -> Dict[str, object]:
    project = database.get_project(project_id)
    if project is None:
        raise ApiError(
            "PROJECT_NOT_FOUND",
            "The requested project was not found.",
            404,
            {"project_id": project_id},
            "Scan the project before creating an experiment.",
        )
    try:
        root = Path(str(project["path"])).resolve(strict=True)
    except OSError as error:
        raise ApiError(
            "PROJECT_PATH_NOT_FOUND",
            "The stored project directory no longer exists.",
            404,
            {"project_id": project_id, "project_path": str(project["path"])},
            "Restore the project directory or scan it again at its new location.",
        ) from error
    if not any(_is_relative_to(root, allowed) for allowed in settings.allowed_roots):
        raise ApiError(
            "PROJECT_PATH_NOT_ALLOWED",
            "The stored project is outside configured allowed roots.",
            403,
            {"project_id": project_id},
            "Update LABPILOT_ALLOWED_ROOTS or rescan an allowed project.",
        )
    return project


def validate_python(value: str, settings: Settings) -> Path:
    try:
        path = Path(value).expanduser().resolve(strict=True)
    except OSError as error:
        raise ApiError(
            "PYTHON_NOT_FOUND",
            "The configured Python executable was not found.",
            422,
            {"python_path": value},
            "Choose a Python executable listed in LABPILOT_ALLOWED_PYTHONS.",
        ) from error
    if path not in settings.allowed_python_executables:
        raise ApiError(
            "PYTHON_NOT_ALLOWED",
            "The Python executable is not in the configured allowlist.",
            403,
            {"python_path": str(path)},
            "Add the exact executable to LABPILOT_ALLOWED_PYTHONS and restart the API.",
        )
    if not os.access(str(path), os.X_OK):
        raise ApiError(
            "PYTHON_NOT_EXECUTABLE",
            "The configured Python path is not executable.",
            422,
            {"python_path": str(path)},
        )
    return path


def validate_entry(project_root: Path, value: str) -> Tuple[Path, str]:
    relative = Path(value)
    if relative.is_absolute() or ".." in relative.parts:
        raise ApiError(
            "TRAIN_ENTRY_INVALID",
            "train_entry must be a project-relative path.",
            422,
            {"train_entry": value},
        )
    try:
        resolved = (project_root / relative).resolve(strict=True)
    except OSError as error:
        raise ApiError(
            "TRAIN_ENTRY_NOT_FOUND",
            "The training entry file was not found.",
            422,
            {"train_entry": value},
        ) from error
    if not _is_relative_to(resolved, project_root) or not resolved.is_file():
        raise ApiError(
            "TRAIN_ENTRY_INVALID",
            "The training entry must be a file inside the project.",
            422,
            {"train_entry": value},
        )
    if resolved.suffix.lower() != ".py":
        raise ApiError(
            "TRAIN_ENTRY_INVALID",
            "The training entry must be a Python file.",
            422,
            {"train_entry": value},
        )
    return resolved, resolved.relative_to(project_root).as_posix()


def validate_args(values: Iterable[str]) -> List[str]:
    args = list(values)
    if len(args) > 256:
        raise ApiError("RUN_ARGS_INVALID", "A run can contain at most 256 arguments.", 422)
    for value in args:
        if not isinstance(value, str):
            raise ApiError("RUN_ARGS_INVALID", "Every command argument must be a string.", 422)
        if "\x00" in value or len(value) > 8192:
            raise ApiError("RUN_ARGS_INVALID", "A command argument is invalid or too long.", 422)
    return args


def validate_env(values: Mapping[str, str]) -> Dict[str, str]:
    validated: Dict[str, str] = {}
    for key, value in values.items():
        if key not in ALLOWED_ENV_KEYS or SECRET_PATTERN.search(key):
            raise ApiError(
                "RUN_ENV_NOT_ALLOWED",
                "The run environment contains a disallowed variable.",
                422,
                {"environment_key": key},
                "Use only the documented training environment keys.",
            )
        if not isinstance(value, str) or "\x00" in value or len(value) > 8192:
            raise ApiError("RUN_ENV_INVALID", "A run environment value is invalid.", 422)
        validated[key] = value
    return validated


def normalize_run_config(
    database: Database,
    settings: Settings,
    project_id: str,
    python_path: str,
    train_entry: str,
    command_args: Sequence[str],
    gpu_id: int,
    seed: int,
    environment: Mapping[str, str],
    run_kind: str,
) -> Dict[str, object]:
    project = resolve_project(database, settings, project_id)
    project_root = Path(str(project["path"]))
    interpreter = validate_python(python_path, settings)
    _, normalized_entry = validate_entry(project_root, train_entry)
    if gpu_id < 0 and not (run_kind == "smoke" and settings.allow_cpu_smoke):
        raise ApiError(
            "GPU_REQUIRED",
            "A non-negative NVIDIA GPU index is required.",
            422,
            {"gpu_id": gpu_id},
            "Select an NVIDIA GPU or explicitly enable CPU smoke tests for development.",
        )
    args = validate_args(command_args)
    env = validate_env(environment)
    return {
        "project_id": project_id,
        "project_root": str(project_root),
        "python_path": str(interpreter),
        "train_entry": normalized_entry,
        "command_args": args,
        "gpu_id": gpu_id,
        "seed": seed,
        "environment": env,
        "run_kind": run_kind,
    }


def create_experiment(
    database: Database,
    project_id: str,
    name: str,
    objective: str,
    config: Dict[str, object],
) -> Dict[str, object]:
    experiment_id = new_id("experiment")
    database.execute(
        """
        INSERT INTO experiments (id, project_id, name, objective, config_json, status)
        VALUES (?, ?, ?, ?, ?, 'DRAFT')
        """,
        (experiment_id, project_id, name, objective, canonical_json(config)),
    )
    return get_experiment(database, experiment_id)


def get_experiment(database: Database, experiment_id: str) -> Dict[str, object]:
    row = database.fetch_one("SELECT * FROM experiments WHERE id = ?", (experiment_id,))
    if row is None:
        raise ApiError(
            "EXPERIMENT_NOT_FOUND",
            "The requested experiment was not found.",
            404,
            {"experiment_id": experiment_id},
        )
    row["config"] = json.loads(str(row.pop("config_json")))
    return row


def _validate_formal_environment(
    settings: Settings, normalized: Mapping[str, object]
) -> Dict[str, object]:
    gpu_id = int(normalized["gpu_id"])
    environment = probe_environment(
        str(normalized["python_path"]),
        settings.allowed_python_executables,
        gpu_index=gpu_id,
        timeout_seconds=5,
    )
    torch = environment.get("torch")
    if not isinstance(torch, dict) or torch.get("cuda_available") is not True:
        raise ApiError(
            "CUDA_UNAVAILABLE",
            "CUDA is not available in the selected Python environment.",
            422,
            {"python_path": normalized["python_path"], "gpu_id": gpu_id},
            "Choose an allowlisted Python environment with CUDA-enabled PyTorch.",
        )
    gpus = environment.get("gpus")
    if not isinstance(gpus, list) or not any(
        isinstance(gpu, dict) and gpu.get("index") == gpu_id for gpu in gpus
    ):
        raise ApiError(
            "GPU_NOT_FOUND",
            "The selected NVIDIA GPU was not found.",
            422,
            {"gpu_id": gpu_id},
            "Choose a GPU index reported by the environment inspection endpoint.",
        )
    return environment


def validate_experiment(
    database: Database,
    settings: Settings,
    experiment_id: str,
    run_config: Dict[str, object],
) -> Dict[str, object]:
    experiment = get_experiment(database, experiment_id)
    normalized = normalize_run_config(
        database,
        settings,
        str(experiment["project_id"]),
        str(run_config["python_path"]),
        str(run_config["train_entry"]),
        list(run_config.get("command_args", [])),
        int(run_config.get("gpu_id", 0)),
        int(run_config.get("seed", 0)),
        dict(run_config.get("environment", {})),
        str(run_config.get("run_kind", "formal")),
    )
    digest = config_digest(normalized)
    environment_snapshot = None
    if normalized["run_kind"] == "formal":
        environment_snapshot = _validate_formal_environment(settings, normalized)
    return {
        "experiment_id": experiment_id,
        "status": "VALIDATED",
        "validation_digest": digest,
        "normalized_config": normalized,
        "environment_snapshot": environment_snapshot,
        "warnings": [],
    }


def request_approval(
    database: Database,
    settings: Settings,
    action: str,
    target_id: str,
    digest: str,
) -> Dict[str, object]:
    approval_id = new_id("approval")
    expires_at = (
        datetime.now(timezone.utc) + timedelta(seconds=settings.approval_ttl_seconds)
    ).isoformat()
    database.execute(
        """
        INSERT INTO approvals (id, action, target_id, digest, status, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (approval_id, action, target_id, digest, APPROVAL_PENDING, expires_at),
    )
    return get_approval(database, approval_id)


def get_approval(database: Database, approval_id: str) -> Dict[str, object]:
    row = database.fetch_one("SELECT * FROM approvals WHERE id = ?", (approval_id,))
    if row is None:
        raise ApiError(
            "APPROVAL_NOT_FOUND",
            "The approval request was not found.",
            404,
            {"approval_id": approval_id},
        )
    if (
        row["status"] in {APPROVAL_PENDING, APPROVAL_APPROVED}
        and row["consumed_at"] is None
        and parse_time(str(row["expires_at"])) < datetime.now(timezone.utc)
    ):
        database.execute(
            "UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND consumed_at IS NULL",
            (APPROVAL_EXPIRED, utc_now(), approval_id),
        )
        row["status"] = APPROVAL_EXPIRED
    return row


def decide_approval(
    database: Database,
    approval_id: str,
    approved: bool,
    reason: Optional[str],
) -> Dict[str, object]:
    approval = get_approval(database, approval_id)
    if approval["status"] != APPROVAL_PENDING:
        raise ApiError(
            "APPROVAL_ALREADY_DECIDED",
            "The approval request is no longer pending.",
            409,
            {"approval_id": approval_id, "status": approval["status"]},
        )
    status = APPROVAL_APPROVED if approved else APPROVAL_REJECTED
    changed = database.execute(
        """
        UPDATE approvals SET status = ?, decided_at = ?, reason = ?
        WHERE id = ? AND status = ?
        """,
        (status, utc_now(), reason, approval_id, APPROVAL_PENDING),
    )
    if changed != 1:
        raise ApiError("APPROVAL_CONFLICT", "The approval decision conflicted with another request.", 409)
    return get_approval(database, approval_id)


def consume_approval(
    connection: Any,
    approval_id: str,
    action: str,
    target_id: str,
    digest: str,
) -> None:
    row = connection.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
    if row is None:
        raise ApiError("APPROVAL_NOT_FOUND", "The approval request was not found.", 404)
    if row["status"] != APPROVAL_APPROVED or row["consumed_at"] is not None:
        raise ApiError("APPROVAL_INVALID", "The approval is not approved or was already consumed.", 409)
    if row["action"] != action or row["target_id"] != target_id or row["digest"] != digest:
        raise ApiError("APPROVAL_MISMATCH", "The approval does not match this exact operation.", 409)
    if parse_time(row["expires_at"]) < datetime.now(timezone.utc):
        connection.execute(
            "UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?",
            (APPROVAL_EXPIRED, utc_now(), approval_id),
        )
        raise ApiError(
            "APPROVAL_EXPIRED",
            "The approval has expired.",
            409,
            commit_transaction=True,
        )
    connection.execute(
        "UPDATE approvals SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL",
        (utc_now(), approval_id),
    )
