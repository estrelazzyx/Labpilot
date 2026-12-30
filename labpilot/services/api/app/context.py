from typing import Dict, Mapping, Optional, Sequence


_PROJECT_FIELDS = (
    "id",
    "project_id",
    "name",
    "path",
    "commit",
    "git_commit",
    "framework",
)
_EXPERIMENT_FIELDS = (
    "id",
    "experiment_id",
    "name",
    "goal",
    "status",
    "dataset",
)
_RUN_FIELDS = (
    "id",
    "run_id",
    "status",
    "started_at",
    "finished_at",
    "duration",
    "duration_seconds",
    "exit_code",
    "metrics",
    "best_epoch",
    "best_accuracy",
    "max_gpu_memory",
    "max_gpu_memory_mb",
    "checkpoint",
)
_FORBIDDEN_KEYS = {
    "argv",
    "code",
    "command",
    "log",
    "logs",
    "raw_log",
    "raw_logs",
    "script",
    "source",
    "source_code",
    "stderr",
    "stdout",
    "traceback",
}
_MAX_STRING_LENGTH = 256
_MAX_COLLECTION_ITEMS = 12


def _is_forbidden(key: str) -> bool:
    normalized = key.lower().replace("-", "_")
    return normalized in _FORBIDDEN_KEYS or normalized.endswith(
        ("_log", "_logs", "_script", "_source")
    )


def _compact(value: object) -> object:
    if isinstance(value, str):
        if len(value) <= _MAX_STRING_LENGTH:
            return value
        return value[: _MAX_STRING_LENGTH - 3] + "..."
    if isinstance(value, Mapping):
        compacted: Dict[str, object] = {}
        for key, nested_value in value.items():
            name = str(key)
            if _is_forbidden(name):
                continue
            compacted[name] = _compact(nested_value)
            if len(compacted) == _MAX_COLLECTION_ITEMS:
                break
        return compacted
    if isinstance(value, (list, tuple)):
        return [_compact(item) for item in value[:_MAX_COLLECTION_ITEMS]]
    return value


def _select(
    source: Mapping[str, object], allowed_fields: Sequence[str]
) -> Dict[str, object]:
    return {
        key: _compact(source[key])
        for key in allowed_fields
        if key in source and not _is_forbidden(key)
    }


def build_context_summary(
    facts_or_project: Mapping[str, object],
    experiment: Optional[Mapping[str, object]] = None,
    run: Optional[Mapping[str, object]] = None,
) -> Dict[str, Dict[str, object]]:
    """Return a bounded project/experiment/run summary without logs or code."""
    if experiment is None and run is None and any(
        key in facts_or_project for key in ("project", "experiment", "run")
    ):
        nested_project = facts_or_project.get("project", {})
        nested_experiment = facts_or_project.get("experiment", {})
        nested_run = facts_or_project.get("run", {})
        project_source = nested_project if isinstance(nested_project, Mapping) else {}
        experiment_source = (
            nested_experiment if isinstance(nested_experiment, Mapping) else {}
        )
        run_source = nested_run if isinstance(nested_run, Mapping) else {}
    else:
        project_source = facts_or_project
        experiment_source = experiment or {}
        run_source = run or {}

    return {
        "project": _select(project_source, _PROJECT_FIELDS),
        "experiment": _select(experiment_source, _EXPERIMENT_FIELDS),
        "run": _select(run_source, _RUN_FIELDS),
    }
