import math

import pytest

from app.analysis import (
    analyze_training_log,
    compare_runs,
    diagnose_training_log,
    parse_training_log,
)


def test_parse_training_log_extracts_all_metrics_and_source_context() -> None:
    first_line = (
        "[2026-09-09T10:11:12Z] Epoch: 2 step=40 train_loss=.75 "
        "val_loss: 8.2e-1 accuracy=91.5% precision: 0.90 recall=0.88 "
        "f1: 0.89 learning-rate=1e-4 gpu memory mb: 1,024"
    )
    third_line = "2026/09/09 10:12:13 epoch=3 train loss: NaN"
    log = "{}\nprogress only\n{}".format(first_line, third_line)

    parsed = parse_training_log(log)

    assert parsed[0] == {
        "line_number": 1,
        "timestamp": "2026-09-09T10:11:12Z",
        "raw_line": first_line,
        "metrics": {
            "epoch": 2,
            "step": 40,
            "train_loss": 0.75,
            "val_loss": 0.82,
            "accuracy": 91.5,
            "precision": 0.9,
            "recall": 0.88,
            "f1": 0.89,
            "learning_rate": 0.0001,
            "gpu_memory_mb": 1024.0,
        },
    }
    assert parsed[1]["line_number"] == 3
    assert parsed[1]["timestamp"] == "2026/09/09 10:12:13"
    assert parsed[1]["raw_line"] == third_line
    assert parsed[1]["metrics"]["epoch"] == 3
    assert math.isnan(parsed[1]["metrics"]["train_loss"])


def test_diagnose_training_log_finds_runtime_failures() -> None:
    log = "\n".join(
        [
            "2026-09-09 01:00:00 CUDA out of memory",
            "epoch=1 train_loss=NaN",
            "FileNotFoundError: No such file or directory: '/data/train.csv'",
            "ModuleNotFoundError: No module named 'torchvision'",
            "RuntimeError: size mismatch for classifier.weight",
            "TimeoutError: data worker timed out",
            "Process exited with code 137",
        ]
    )

    diagnostics = diagnose_training_log(log)

    assert {diagnosis["error_type"] for diagnosis in diagnostics} == {
        "out_of_memory",
        "non_finite_metric",
        "data_path_error",
        "missing_dependency",
        "checkpoint_mismatch",
        "timeout",
        "abnormal_exit",
    }
    for diagnosis in diagnostics:
        assert 0.0 <= diagnosis["confidence"] <= 1.0
        assert diagnosis["evidence"]
        assert diagnosis["suggestions"]
    assert diagnostics[0]["evidence"][0] == {
        "line_number": 1,
        "timestamp": "2026-09-09 01:00:00",
        "raw_line": "2026-09-09 01:00:00 CUDA out of memory",
    }


def test_analyze_training_log_detects_plateau_and_overfitting() -> None:
    log = "\n".join(
        [
            "epoch=1 train_loss=1.00 val_loss=.50 f1=.8000",
            "epoch=2 train_loss=.88 val_loss=.54 f1=.8004",
            "epoch=3 train_loss=.76 val_loss=.58 f1=.8002",
            "epoch=4 train_loss=.64 val_loss=.63 f1=.8003",
            "epoch=5 train_loss=.52 val_loss=.69 f1=.8001",
        ]
    )

    result = analyze_training_log(log)

    diagnoses = result["diagnostics"]
    plateau = next(
        diagnosis
        for diagnosis in diagnoses
        if diagnosis["error_type"] == "metric_plateau"
    )
    overfitting = next(
        diagnosis for diagnosis in diagnoses if diagnosis["error_type"] == "overfitting"
    )
    assert plateau["metric"] == "f1"
    assert [item["line_number"] for item in plateau["evidence"]] == [1, 2, 3, 4, 5]
    assert [item["line_number"] for item in overfitting["evidence"]] == [1, 2, 3, 4, 5]


def test_compare_runs_ranks_metric_and_reports_fairness_differences() -> None:
    comparison = compare_runs(
        [
            {
                "run_id": "baseline",
                "log": "epoch=1 val_loss=.50\nepoch=2 val_loss=.40",
                "metadata": {
                    "code_version": "abc123",
                    "dataset": "images-v1",
                    "seed": 7,
                    "hyperparameters": {"batch_size": 32, "optimizer": "adam"},
                },
            },
            {
                "run_id": "candidate",
                "log": "epoch=1 val_loss=.45\nepoch=2 val_loss=.35",
                "metadata": {
                    "code_version": "def456",
                    "dataset": "images-v2",
                    "seed": 8,
                    "hyperparameters": {"batch_size": 64, "optimizer": "adam"},
                },
            },
        ],
        "validation loss",
    )

    assert comparison["metric"] == "val_loss"
    assert comparison["direction"] == "lower"
    assert comparison["ranking"] == ["candidate", "baseline"]
    assert comparison["runs"] == [
        {
            "run_id": "baseline",
            "value": 0.4,
            "line_number": 2,
            "timestamp": None,
        },
        {
            "run_id": "candidate",
            "value": 0.35,
            "line_number": 2,
            "timestamp": None,
        },
    ]
    fairness = comparison["fairness"]
    assert fairness["comparable"] is False
    assert {warning["field"] for warning in fairness["warnings"]} == {
        "code_version",
        "dataset",
        "seed",
        "hyperparameters.batch_size",
    }


def test_compare_runs_accepts_parsed_lines_and_rejects_invalid_input() -> None:
    parsed = parse_training_log("accuracy=.7\naccuracy=.8")
    metadata = {
        "code_version": "abc123",
        "dataset": "images-v1",
        "seed": 7,
        "hyperparameters": {"batch_size": 32},
    }
    comparison = compare_runs(
        [
            {"run_id": "a", "parsed_lines": parsed, "metadata": metadata},
            {"run_id": "b", "parsed_lines": parsed, "metadata": metadata},
        ],
        "accuracy",
    )

    assert comparison["ranking"] == ["a", "b"]
    assert comparison["fairness"] == {"comparable": True, "warnings": []}

    with pytest.raises(ValueError, match="unsupported metric"):
        compare_runs([], "bleu")
    with pytest.raises(ValueError, match="unique"):
        compare_runs([{"run_id": "a"}, {"run_id": "a"}], "f1")
    with pytest.raises(ValueError, match="at least 3"):
        diagnose_training_log("", plateau_window=2)


def test_compare_runs_checks_run_kind_and_terminal_status_when_present() -> None:
    shared = {
        "code_version": "abc123",
        "dataset": "images-v1",
        "seed": 7,
        "hyperparameters": {"batch_size": 32},
    }

    comparison = compare_runs(
        [
            {
                "run_id": "smoke",
                "status": "SUCCEEDED",
                "log": "accuracy=.7",
                "metadata": dict(shared, run_kind="smoke"),
            },
            {
                "run_id": "formal",
                "status": "FAILED",
                "log": "accuracy=.8",
                "metadata": dict(shared, run_kind="formal"),
            },
        ],
        "accuracy",
    )

    warnings = comparison["fairness"]["warnings"]
    assert {warning["field"] for warning in warnings} == {
        "run_kind",
        "status",
    }
    assert comparison["fairness"]["comparable"] is False
