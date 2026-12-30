import json
import subprocess
from pathlib import Path
from typing import Dict, List, Sequence

from app.environment import CommandResult, probe_environment


PYTHON = Path("/opt/labpilot/venv/bin/python")


def python_output(torch_installed: bool = True) -> str:
    return json.dumps(
        {
            "python": {
                "path": str(PYTHON),
                "version": "3.11.9",
                "venv": {"active": True, "prefix": "/opt/labpilot/venv"},
                "conda": {"active": False, "prefix": None, "name": None},
            },
            "torch": {
                "installed": torch_installed,
                "version": "2.7.0" if torch_installed else None,
                "cuda_available": torch_installed,
                "cuda_version": "12.8" if torch_installed else None,
                "cudnn_version": 90501 if torch_installed else None,
            },
            "probe_errors": [],
        }
    )


class FakeRunner:
    def __init__(self, responses: Dict[str, object]) -> None:
        self.responses = responses
        self.commands: List[Sequence[str]] = []
        self.timeouts: List[float] = []

    def __call__(self, command: Sequence[str], timeout: float) -> CommandResult:
        self.commands.append(command)
        self.timeouts.append(timeout)
        if command[0] == str(PYTHON):
            key = "python"
        elif str(command[1]).startswith("--query-gpu="):
            key = "gpus"
        else:
            key = "processes"
        response = self.responses[key]
        if isinstance(response, BaseException):
            raise response
        assert isinstance(response, CommandResult)
        return response


def result(stdout: str) -> CommandResult:
    return CommandResult(returncode=0, stdout=stdout, stderr="")


def test_probe_returns_python_torch_cuda_cudnn_and_gpu_processes() -> None:
    runner = FakeRunner(
        {
            "python": result(python_output()),
            "gpus": result(
                '0, "NVIDIA RTX 6000 Ada", GPU-a, 49140, 1024, 48116, 8\n'
            ),
            "processes": result('GPU-a, 412, "python, worker.py", 768\n'),
        }
    )

    environment = probe_environment(
        PYTHON,
        [PYTHON],
        gpu_index=0,
        command_runner=runner,
        timeout_seconds=2.5,
    )

    assert environment["python"] == {
        "path": str(PYTHON),
        "version": "3.11.9",
        "venv": {"active": True, "prefix": "/opt/labpilot/venv"},
        "conda": {"active": False, "prefix": None, "name": None},
    }
    assert environment["torch"] == {
        "installed": True,
        "version": "2.7.0",
        "cuda_available": True,
        "cuda_version": "12.8",
        "cudnn_version": 90501,
    }
    assert environment["gpus"] == [
        {
            "index": 0,
            "name": "NVIDIA RTX 6000 Ada",
            "uuid": "GPU-a",
            "memory_total_mb": 49140,
            "memory_used_mb": 1024,
            "memory_free_mb": 48116,
            "utilization_percent": 8,
            "processes": [
                {"pid": 412, "name": "python, worker.py", "used_memory_mb": 768}
            ],
        }
    ]
    assert environment["warnings"] == []
    assert all("--id=0" in command for command in runner.commands[1:])
    assert runner.timeouts == [2.5, 2.5, 2.5]


def test_probe_reports_missing_torch_without_failing() -> None:
    runner = FakeRunner(
        {
            "python": result(python_output(torch_installed=False)),
            "gpus": result("0, NVIDIA A100, GPU-a, 40960, 0, 40960, 0\n"),
            "processes": result(""),
        }
    )

    environment = probe_environment(PYTHON, [PYTHON], command_runner=runner)

    assert environment["torch"]["installed"] is False
    assert environment["torch"]["cuda_available"] is False
    assert environment["warnings"] == [
        {
            "code": "TORCH_NOT_INSTALLED",
            "source": "python",
            "message": "PyTorch is not installed in the selected Python environment",
        }
    ]


def test_probe_reports_missing_nvidia_smi_without_failing() -> None:
    runner = FakeRunner(
        {
            "python": result(python_output()),
            "gpus": FileNotFoundError("nvidia-smi"),
            "processes": result(""),
        }
    )

    environment = probe_environment(PYTHON, [PYTHON], command_runner=runner)

    assert environment["gpus"] == []
    assert environment["warnings"][0]["code"] == "COMMAND_NOT_FOUND"
    assert environment["warnings"][0]["source"] == "nvidia-smi.gpus"
    assert len(runner.commands) == 2


def test_probe_parses_quoted_csv_and_not_supported_values() -> None:
    runner = FakeRunner(
        {
            "python": result(python_output()),
            "gpus": result(
                '1, "NVIDIA A100, PCIe", GPU-b, 40960, N/A, N/A, [Not Supported]\n'
                "0, NVIDIA H100, GPU-a, 81559, 2048, 79511, 32\n"
            ),
            "processes": result(
                'GPU-b, 9, "python, trainer.py", N/A\n'
                "GPU-a, 7, python, 1024\n"
            ),
        }
    )

    environment = probe_environment(PYTHON, [PYTHON], command_runner=runner)

    assert [gpu["index"] for gpu in environment["gpus"]] == [0, 1]
    assert environment["gpus"][1] == {
        "index": 1,
        "name": "NVIDIA A100, PCIe",
        "uuid": "GPU-b",
        "memory_total_mb": 40960,
        "memory_used_mb": None,
        "memory_free_mb": None,
        "utilization_percent": None,
        "processes": [
            {"pid": 9, "name": "python, trainer.py", "used_memory_mb": None}
        ],
    }
    assert environment["warnings"] == []


def test_probe_reports_timeout_and_continues_other_checks() -> None:
    runner = FakeRunner(
        {
            "python": subprocess.TimeoutExpired([str(PYTHON), "-c"], 0.1),
            "gpus": result("0, NVIDIA A100, GPU-a, 40960, 0, 40960, 0\n"),
            "processes": result(""),
        }
    )

    environment = probe_environment(
        PYTHON,
        [PYTHON],
        command_runner=runner,
        timeout_seconds=0.1,
    )

    assert environment["python"]["version"] is None
    assert environment["gpus"][0]["uuid"] == "GPU-a"
    assert environment["warnings"][0]["code"] == "COMMAND_TIMEOUT"
    assert environment["warnings"][0]["source"] == "python"
    assert len(runner.commands) == 3
