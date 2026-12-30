import math
import re
from collections.abc import Mapping, Sequence
from typing import Dict, List, Optional, Pattern, Tuple


METRIC_NAMES = (
    "epoch",
    "step",
    "train_loss",
    "val_loss",
    "accuracy",
    "precision",
    "recall",
    "f1",
    "learning_rate",
    "gpu_memory_mb",
)
PERFORMANCE_METRICS = (
    "train_loss",
    "val_loss",
    "accuracy",
    "precision",
    "recall",
    "f1",
)

_METRIC_PATTERN = re.compile(
    r"(?<![A-Za-z0-9_])"
    r"(?P<key>"
    r"epoch|step|train[_ -]?loss|val(?:idation)?[_ -]?loss|accuracy|"
    r"precision|recall|f1|learning[_ -]?rate|gpu[_ -]?memory[_ -]?mb"
    r")"
    r"\s*(?:=|:)\s*"
    r"(?P<value>"
    r"[-+]?(?:(?:\d+(?:,\d{3})*(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|"
    r"nan|inf(?:inity)?)"
    r")"
    r"(?:\s*%)?"
    r"(?![A-Za-z0-9_])",
    re.IGNORECASE,
)
_TIMESTAMP_PATTERNS = (
    re.compile(
        r"^\s*\[(?P<timestamp>\d{4}[-/]\d{2}[-/]\d{2}"
        r"(?:[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?)\]"
    ),
    re.compile(
        r"^\s*(?P<timestamp>\d{4}[-/]\d{2}[-/]\d{2}"
        r"(?:[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?)"
    ),
    re.compile(
        r"\b(?:timestamp|time)\s*(?:=|:)\s*"
        r"(?P<timestamp>\d{4}[-/]\d{2}[-/]\d{2}"
        r"(?:[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?)",
        re.IGNORECASE,
    ),
)
_NON_FINITE_PATTERN = re.compile(
    r"(?<![A-Za-z0-9_])(?:nan|[-+]?inf(?:inity)?)(?![A-Za-z0-9_])",
    re.IGNORECASE,
)


def _normalize_metric_name(name: str) -> str:
    normalized = re.sub(r"[_ -]+", "_", name.strip().lower())
    if normalized == "validation_loss":
        return "val_loss"
    return normalized


def _parse_number(metric: str, value: str) -> object:
    number = float(value.replace(",", ""))
    if metric in {"epoch", "step"} and math.isfinite(number) and number.is_integer():
        return int(number)
    return number


def _timestamp(raw_line: str) -> Optional[str]:
    for pattern in _TIMESTAMP_PATTERNS:
        match = pattern.search(raw_line)
        if match is not None:
            return match.group("timestamp")
    return None


def parse_training_log(log: str) -> List[Dict[str, object]]:
    """Parse metric-bearing lines from a training log without performing I/O."""
    parsed_lines: List[Dict[str, object]] = []
    for line_number, raw_line in enumerate(log.splitlines(), start=1):
        metrics: Dict[str, object] = {}
        for match in _METRIC_PATTERN.finditer(raw_line):
            metric = _normalize_metric_name(match.group("key"))
            metrics[metric] = _parse_number(metric, match.group("value"))
        if metrics:
            parsed_lines.append(
                {
                    "line_number": line_number,
                    "timestamp": _timestamp(raw_line),
                    "raw_line": raw_line,
                    "metrics": metrics,
                }
            )
    return parsed_lines


def _line_evidence(
    lines: Sequence[str], line_numbers: Sequence[int]
) -> List[Dict[str, object]]:
    evidence: List[Dict[str, object]] = []
    for line_number in line_numbers:
        raw_line = lines[line_number - 1]
        evidence.append(
            {
                "line_number": line_number,
                "timestamp": _timestamp(raw_line),
                "raw_line": raw_line,
            }
        )
    return evidence


def _matching_line_numbers(lines: Sequence[str], patterns: Sequence[Pattern[str]]) -> List[int]:
    matches: List[int] = []
    for line_number, raw_line in enumerate(lines, start=1):
        if any(pattern.search(raw_line) is not None for pattern in patterns):
            matches.append(line_number)
    return matches


def _metric_series(
    parsed_lines: Sequence[Mapping[str, object]], metric: str
) -> List[Tuple[Mapping[str, object], float]]:
    series: List[Tuple[Mapping[str, object], float]] = []
    for parsed_line in parsed_lines:
        metrics = parsed_line.get("metrics")
        if not isinstance(metrics, Mapping):
            continue
        value = metrics.get(metric)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        number = float(value)
        if math.isfinite(number):
            series.append((parsed_line, number))
    return series


def _parsed_evidence(
    entries: Sequence[Tuple[Mapping[str, object], float]]
) -> List[Dict[str, object]]:
    evidence: List[Dict[str, object]] = []
    seen_line_numbers = set()
    for parsed_line, unused_value in entries:
        line_number = parsed_line.get("line_number")
        if not isinstance(line_number, int) or line_number in seen_line_numbers:
            continue
        seen_line_numbers.add(line_number)
        evidence.append(
            {
                "line_number": line_number,
                "timestamp": parsed_line.get("timestamp"),
                "raw_line": parsed_line.get("raw_line", ""),
            }
        )
    return evidence


def _slope(values: Sequence[float]) -> float:
    midpoint = (len(values) - 1) / 2.0
    denominator = sum((index - midpoint) ** 2 for index in range(len(values)))
    if denominator == 0:
        return 0.0
    mean = sum(values) / len(values)
    return sum(
        (index - midpoint) * (value - mean) for index, value in enumerate(values)
    ) / denominator


_TEXT_DIAGNOSTICS = (
    (
        "out_of_memory",
        0.99,
        (
            re.compile(r"\b(?:cuda|gpu|cpu)?\s*out of memory\b", re.IGNORECASE),
            re.compile(r"\bOOM(?:Error)?\b"),
            re.compile(r"cannot allocate memory", re.IGNORECASE),
            re.compile(r"memory allocation (?:failed|error)", re.IGNORECASE),
        ),
        (
            "Reduce batch size or sequence length.",
            "Enable gradient accumulation or mixed precision.",
            "Inspect retained tensors and clear unused model state.",
        ),
    ),
    (
        "data_path_error",
        0.96,
        (
            re.compile(r"FileNotFoundError", re.IGNORECASE),
            re.compile(r"No such file or directory", re.IGNORECASE),
            re.compile(
                r"(?:dataset|data (?:file|path)).*(?:not found|does not exist)",
                re.IGNORECASE,
            ),
            re.compile(
                r"(?:failed|unable) to (?:find|open|read|load).*(?:data|dataset)",
                re.IGNORECASE,
            ),
        ),
        (
            "Verify the configured dataset path exists on the training host.",
            "Check mount points, permissions, and the process working directory.",
        ),
    ),
    (
        "missing_dependency",
        0.99,
        (
            re.compile(r"ModuleNotFoundError", re.IGNORECASE),
            re.compile(r"No module named", re.IGNORECASE),
            re.compile(
                r"ImportError:\s*(?:cannot import|DLL load failed)", re.IGNORECASE
            ),
            re.compile(r"(?:command|executable) not found", re.IGNORECASE),
        ),
        (
            "Install the missing package or executable in the run environment.",
            "Reproduce the environment from its pinned dependency file.",
        ),
    ),
    (
        "checkpoint_mismatch",
        0.97,
        (
            re.compile(r"size mismatch for", re.IGNORECASE),
            re.compile(r"Error\(s\) in loading state_dict", re.IGNORECASE),
            re.compile(
                r"(?:missing|unexpected) key\(s\).*state_dict", re.IGNORECASE
            ),
            re.compile(r"checkpoint.*(?:incompatible|mismatch)", re.IGNORECASE),
        ),
        (
            "Load a checkpoint produced by the same model architecture.",
            "Verify output dimensions and checkpoint loading strictness.",
        ),
    ),
    (
        "timeout",
        0.97,
        (
            re.compile(r"\btime(?:d)? out\b", re.IGNORECASE),
            re.compile(r"\btimeout(?:error)?\b", re.IGNORECASE),
            re.compile(r"deadline exceeded", re.IGNORECASE),
            re.compile(r"time limit (?:exceeded|reached)", re.IGNORECASE),
        ),
        (
            "Increase the time limit only after identifying the slow stage.",
            "Check data loading, synchronization, and external service latency.",
        ),
    ),
    (
        "abnormal_exit",
        0.92,
        (
            re.compile(
                r"(?:exit(?:ed)?|return) (?:with )?code\s*[=:]?\s*-?[1-9]\d*",
                re.IGNORECASE,
            ),
            re.compile(
                r"\b(?:SIGKILL|SIGTERM|SIGSEGV|segmentation fault)\b",
                re.IGNORECASE,
            ),
            re.compile(r"^(?:fatal|FATAL)(?:\b|:)", re.IGNORECASE),
            re.compile(
                r"Traceback \(most recent call last\)", re.IGNORECASE
            ),
            re.compile(r"subprocess\.CalledProcessError", re.IGNORECASE),
        ),
        (
            "Inspect the first exception or signal before the exit message.",
            "Capture the process exit code and complete stderr in the next run.",
        ),
    ),
)


def diagnose_training_log(
    log: str,
    parsed_lines: Optional[Sequence[Mapping[str, object]]] = None,
    plateau_window: int = 5,
    plateau_relative_tolerance: float = 0.002,
) -> List[Dict[str, object]]:
    """Return evidence-backed failure and training-quality diagnoses."""
    if plateau_window < 3:
        raise ValueError("plateau_window must be at least 3")
    if plateau_relative_tolerance < 0:
        raise ValueError("plateau_relative_tolerance must be non-negative")

    records = list(parsed_lines) if parsed_lines is not None else parse_training_log(log)
    lines = log.splitlines()
    diagnostics: List[Dict[str, object]] = []

    for error_type, confidence, patterns, suggestions in _TEXT_DIAGNOSTICS:
        line_numbers = _matching_line_numbers(lines, patterns)
        if line_numbers:
            diagnostics.append(
                {
                    "error_type": error_type,
                    "confidence": confidence,
                    "evidence": _line_evidence(lines, line_numbers[:3]),
                    "suggestions": list(suggestions),
                }
            )

    non_finite_line_numbers = _matching_line_numbers(lines, (_NON_FINITE_PATTERN,))
    if non_finite_line_numbers:
        diagnostics.append(
            {
                "error_type": "non_finite_metric",
                "confidence": 0.99,
                "evidence": _line_evidence(lines, non_finite_line_numbers[:3]),
                "suggestions": [
                    "Check inputs, targets, and loss denominators for invalid values.",
                    "Reduce the learning rate and enable gradient clipping.",
                    "Log gradients and activations immediately before divergence.",
                ],
            }
        )

    for metric in PERFORMANCE_METRICS:
        series = _metric_series(records, metric)
        if len(series) < plateau_window:
            continue
        recent = series[-plateau_window:]
        values = [value for unused_record, value in recent]
        scale = max(max(abs(value) for value in values), 1e-12)
        relative_span = (max(values) - min(values)) / scale
        if relative_span <= plateau_relative_tolerance:
            diagnostics.append(
                {
                    "error_type": "metric_plateau",
                    "confidence": 0.82,
                    "metric": metric,
                    "evidence": _parsed_evidence(recent),
                    "suggestions": [
                        "Review the learning-rate schedule and optimizer settings.",
                        "Confirm that batches and labels vary across steps.",
                        "Consider early stopping if the validation metric is stable.",
                    ],
                }
            )

    train_series = _metric_series(records, "train_loss")
    val_series = _metric_series(records, "val_loss")
    overfit_window = min(5, len(train_series), len(val_series))
    if overfit_window >= 4:
        recent_train = train_series[-overfit_window:]
        recent_val = val_series[-overfit_window:]
        train_values = [value for unused_record, value in recent_train]
        val_values = [value for unused_record, value in recent_val]
        train_drop = (train_values[0] - train_values[-1]) / max(
            abs(train_values[0]), 1e-12
        )
        val_rise = (val_values[-1] - val_values[0]) / max(
            abs(val_values[0]), 1e-12
        )
        if (
            train_drop >= 0.05
            and val_rise >= 0.05
            and _slope(train_values) < 0
            and _slope(val_values) > 0
        ):
            diagnostics.append(
                {
                    "error_type": "overfitting",
                    "confidence": round(
                        min(0.98, 0.8 + min(train_drop, val_rise) * 0.3), 2
                    ),
                    "evidence": _parsed_evidence(recent_train + recent_val),
                    "suggestions": [
                        "Use early stopping at the best validation checkpoint.",
                        "Increase regularization or data augmentation.",
                        "Reduce model capacity if the train-validation gap persists.",
                    ],
                }
            )

    return diagnostics


def analyze_training_log(log: str) -> Dict[str, object]:
    parsed_lines = parse_training_log(log)
    return {
        "parsed_lines": parsed_lines,
        "diagnostics": diagnose_training_log(log, parsed_lines),
    }


def _run_records(run: Mapping[str, object]) -> Sequence[Mapping[str, object]]:
    records = run.get("parsed_lines")
    if isinstance(records, Sequence) and not isinstance(records, (str, bytes)):
        return [record for record in records if isinstance(record, Mapping)]
    analysis = run.get("analysis")
    if isinstance(analysis, Mapping):
        analysis_records = analysis.get("parsed_lines")
        if isinstance(analysis_records, Sequence) and not isinstance(
            analysis_records, (str, bytes)
        ):
            return [
                record for record in analysis_records if isinstance(record, Mapping)
            ]
    log = run.get("log")
    if isinstance(log, str):
        return parse_training_log(log)
    return []


def _run_metadata(run: Mapping[str, object]) -> Mapping[str, object]:
    combined = dict(run)
    metadata = run.get("metadata")
    if isinstance(metadata, Mapping):
        combined.update(metadata)
    return combined


def _metadata_value(metadata: Mapping[str, object], names: Sequence[str]) -> object:
    for name in names:
        if name in metadata:
            return metadata[name]
    return None


def _fairness_warning(
    field: str,
    values: Mapping[str, object],
    missing_message: str,
    difference_message: str,
) -> Optional[Dict[str, object]]:
    if any(value is None for value in values.values()):
        return {"field": field, "message": missing_message, "values": dict(values)}
    distinct = {repr(value) for value in values.values()}
    if len(distinct) > 1:
        return {
            "field": field,
            "message": difference_message,
            "values": dict(values),
        }
    return None


def compare_runs(
    runs: Sequence[Mapping[str, object]], metric: str
) -> Dict[str, object]:
    """Compare the latest finite value of one metric across training runs."""
    normalized_metric = _normalize_metric_name(metric)
    if normalized_metric not in METRIC_NAMES:
        raise ValueError("unsupported metric: {}".format(metric))

    run_results: List[Dict[str, object]] = []
    metadata_by_run: Dict[str, Mapping[str, object]] = {}
    used_run_ids = set()
    for index, run in enumerate(runs, start=1):
        identifier = run.get("run_id", run.get("name", "run-{}".format(index)))
        run_id = str(identifier)
        if run_id in used_run_ids:
            raise ValueError("run identifiers must be unique")
        used_run_ids.add(run_id)
        metadata_by_run[run_id] = _run_metadata(run)

        series = _metric_series(_run_records(run), normalized_metric)
        if series:
            parsed_line, value = series[-1]
            run_results.append(
                {
                    "run_id": run_id,
                    "value": value,
                    "line_number": parsed_line.get("line_number"),
                    "timestamp": parsed_line.get("timestamp"),
                }
            )
        else:
            run_results.append(
                {
                    "run_id": run_id,
                    "value": None,
                    "line_number": None,
                    "timestamp": None,
                }
            )

    if normalized_metric in {"train_loss", "val_loss", "gpu_memory_mb"}:
        direction = "lower"
    elif normalized_metric in {"accuracy", "precision", "recall", "f1"}:
        direction = "higher"
    else:
        direction = "neutral"

    ranked = [result for result in run_results if result["value"] is not None]
    if direction != "neutral":
        ranked.sort(
            key=lambda result: float(result["value"]),
            reverse=direction == "higher",
        )

    warnings: List[Dict[str, object]] = []
    field_specs = (
        (
            "code_version",
            ("code_version", "git_commit", "commit"),
            "Code version metadata is missing for one or more runs.",
            "Code versions differ across runs.",
        ),
        (
            "dataset",
            ("dataset", "dataset_version"),
            "Dataset metadata is missing for one or more runs.",
            "Datasets differ across runs.",
        ),
        (
            "seed",
            ("seed",),
            "Seed metadata is missing for one or more runs.",
            "Seeds differ; compare repeated-seed aggregates rather than one run each.",
        ),
    )
    for field, aliases, missing_message, difference_message in field_specs:
        values = {
            run_id: _metadata_value(metadata, aliases)
            for run_id, metadata in metadata_by_run.items()
        }
        warning = _fairness_warning(
            field, values, missing_message, difference_message
        )
        if warning is not None:
            warnings.append(warning)

    optional_field_specs = (
        (
            "run_kind",
            ("run_kind",),
            "Run kind is missing for one or more runs.",
            "Run kinds differ across runs.",
        ),
        (
            "status",
            ("status", "terminal_status"),
            "Terminal status is missing for one or more runs.",
            "Terminal statuses differ across runs.",
        ),
    )
    for field, aliases, missing_message, difference_message in optional_field_specs:
        values = {
            run_id: _metadata_value(metadata, aliases)
            for run_id, metadata in metadata_by_run.items()
        }
        if not any(value is not None for value in values.values()):
            continue
        warning = _fairness_warning(
            field, values, missing_message, difference_message
        )
        if warning is not None:
            warnings.append(warning)

    hyperparameters_by_run = {
        run_id: _metadata_value(metadata, ("hyperparameters", "hparams"))
        for run_id, metadata in metadata_by_run.items()
    }
    missing_hyperparameters = any(
        not isinstance(value, Mapping) for value in hyperparameters_by_run.values()
    )
    if missing_hyperparameters:
        warnings.append(
            {
                "field": "hyperparameters",
                "message": "Hyperparameter metadata is missing for one or more runs.",
                "values": hyperparameters_by_run,
            }
        )
    else:
        keys = sorted(
            {
                str(key)
                for value in hyperparameters_by_run.values()
                if isinstance(value, Mapping)
                for key in value
            }
        )
        for key in keys:
            values = {
                run_id: hyperparameters.get(key)
                if isinstance(hyperparameters, Mapping)
                else None
                for run_id, hyperparameters in hyperparameters_by_run.items()
            }
            warning = _fairness_warning(
                "hyperparameters.{}".format(key),
                values,
                "Hyperparameter '{}' is missing for one or more runs.".format(key),
                "Hyperparameter '{}' differs across runs.".format(key),
            )
            if warning is not None:
                warnings.append(warning)

    return {
        "metric": normalized_metric,
        "direction": direction,
        "runs": run_results,
        "ranking": [result["run_id"] for result in ranked]
        if direction != "neutral"
        else [],
        "fairness": {"comparable": not warnings, "warnings": warnings},
    }
