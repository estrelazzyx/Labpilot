import json
import shlex

from app.context import build_context_summary
from app.reports import generate_report


def complete_facts() -> dict:
    return {
        "goal": "比较两个已记录配置的验证集准确率。",
        "project": {
            "name": "vision-baseline",
            "path": "/workspace/vision-baseline",
            "commit": "abc1234",
        },
        "environment": {
            "hardware": {"gpu": "RTX 4090", "count": 1},
            "software": {"python": "3.11.9", "pytorch": "2.7.0"},
        },
        "parameters": {"epochs": 20, "batch_size": 64},
        "dataset": {"name": "CIFAR-10", "split": "test"},
        "metrics": {"loss": 0.31, "best_epoch": 17, "best_accuracy": 0.91},
        "duration_seconds": 812,
        "max_gpu_memory_mb": 7420,
        "exceptions": [],
        "checkpoint": "checkpoints/epoch-17.pt",
        "argv": ["python", "train.py", "--name", "baseline run"],
        "conclusion": "配置 B 的已记录 accuracy 高于配置 A。",
        "limitations": ["仅比较了一次运行", "未测量训练吞吐量"],
    }


def test_report_marks_missing_metrics() -> None:
    facts = complete_facts()
    del facts["metrics"]

    report = generate_report(facts)

    assert "## 指标\n未提供" in report
    assert "- 最佳 epoch: 未提供" in report
    assert "- 最佳 accuracy: 未提供" in report


def test_report_quotes_reproduction_argv() -> None:
    facts = complete_facts()
    facts["argv"] = [
        "python",
        "train.py",
        "--name",
        "baseline run",
        "--note",
        "it's factual",
    ]

    report = generate_report(facts)

    expected_command = shlex.join(facts["argv"])
    assert "```sh\n{}\n```".format(expected_command) in report


def test_report_uses_only_supplied_conclusion() -> None:
    facts = complete_facts()
    stated_conclusion = facts["conclusion"]

    report = generate_report(facts)

    assert "## 结论\n{}".format(stated_conclusion) in report
    assert "生产就绪" not in report
    assert "可工业化" not in report
    assert "可推广到其他数据集" not in report


def test_context_summary_excludes_long_logs_and_code() -> None:
    marker = "RAW-LOG-MARKER"
    summary = build_context_summary(
        {
            "project": {
                "project_id": "project-1",
                "name": "vision-baseline",
                "commit": "abc1234",
                "source_code": "print('secret')",
            },
            "experiment": {
                "experiment_id": "experiment-1",
                "goal": "measure accuracy",
                "logs": marker * 2_000,
            },
            "run": {
                "run_id": "run-1",
                "status": "completed",
                "metrics": {
                    "accuracy": 0.91,
                    "raw_log": marker * 2_000,
                },
                "stdout": marker * 2_000,
                "code": "import torch",
            },
            "unrelated": {"logs": marker * 2_000},
        }
    )

    serialized = json.dumps(summary, ensure_ascii=False)
    assert set(summary) == {"project", "experiment", "run"}
    assert summary["project"] == {
        "project_id": "project-1",
        "name": "vision-baseline",
        "commit": "abc1234",
    }
    assert summary["experiment"] == {
        "experiment_id": "experiment-1",
        "goal": "measure accuracy",
    }
    assert summary["run"] == {
        "run_id": "run-1",
        "status": "completed",
        "metrics": {"accuracy": 0.91},
    }
    assert marker not in serialized
    assert "print('secret')" not in serialized
