import csv
import io
import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple, Union


PYTHON_PROBE_SCRIPT = """\
import json
import os
import sys

venv_active = hasattr(sys, "real_prefix") or sys.prefix != getattr(sys, "base_prefix", sys.prefix)
conda_prefix = os.environ.get("CONDA_PREFIX")
conda_active = bool(conda_prefix) or os.path.isdir(os.path.join(sys.prefix, "conda-meta"))
if conda_active and not conda_prefix:
    conda_prefix = sys.prefix

result = {
    "python": {
        "path": sys.executable,
        "version": ".".join(str(part) for part in sys.version_info[:3]),
        "venv": {
            "active": venv_active,
            "prefix": sys.prefix if venv_active else None,
        },
        "conda": {
            "active": conda_active,
            "prefix": conda_prefix,
            "name": os.environ.get("CONDA_DEFAULT_ENV") or (
                os.path.basename(conda_prefix) if conda_prefix else None
            ),
        },
    },
    "torch": {
        "installed": False,
        "version": None,
        "cuda_available": False,
        "cuda_version": None,
        "cudnn_version": None,
    },
    "probe_errors": [],
}

try:
    import torch
except ModuleNotFoundError as error:
    if error.name != "torch":
        result["probe_errors"].append(
            "PyTorch import failed because module {!r} is unavailable".format(error.name)
        )
except Exception as error:
    result["probe_errors"].append(
        "PyTorch import failed: {}: {}".format(type(error).__name__, error)
    )
else:
    result["torch"]["installed"] = True
    result["torch"]["version"] = str(torch.__version__)
    result["torch"]["cuda_version"] = getattr(torch.version, "cuda", None)
    try:
        result["torch"]["cuda_available"] = bool(torch.cuda.is_available())
    except Exception as error:
        result["probe_errors"].append(
            "CUDA availability probe failed: {}: {}".format(type(error).__name__, error)
        )
    try:
        result["torch"]["cudnn_version"] = torch.backends.cudnn.version()
    except Exception as error:
        result["probe_errors"].append(
            "cuDNN version probe failed: {}: {}".format(type(error).__name__, error)
        )

print(json.dumps(result))
"""


@dataclass(frozen=True)
class CommandResult:
    returncode: int
    stdout: str
    stderr: str


CommandRunner = Callable[[Sequence[str], float], CommandResult]
PathValue = Union[str, Path]


def run_command(command: Sequence[str], timeout_seconds: float) -> CommandResult:
    completed = subprocess.run(
        list(command),
        capture_output=True,
        check=False,
        shell=False,
        text=True,
        timeout=timeout_seconds,
    )
    return CommandResult(
        returncode=completed.returncode,
        stdout=completed.stdout,
        stderr=completed.stderr,
    )


def _normalized_path(value: PathValue) -> str:
    raw_value = os.fspath(value)
    if not raw_value or "\x00" in raw_value:
        raise ValueError("Python executable path must be non-empty")
    return os.path.normcase(os.path.realpath(os.path.expanduser(raw_value)))


def _allowed_python_path(
    python_executable: PathValue, allowed_python_executables: Iterable[PathValue]
) -> str:
    selected = _normalized_path(python_executable)
    allowed = {_normalized_path(value) for value in allowed_python_executables}
    if selected not in allowed:
        raise ValueError("Python executable is not in the allowed executable list")
    return selected


def _warning(
    warnings: List[Dict[str, object]],
    code: str,
    source: str,
    message: str,
    detail: Optional[str] = None,
) -> None:
    warning: Dict[str, object] = {
        "code": code,
        "source": source,
        "message": message,
    }
    if detail:
        warning["detail"] = detail[:500]
    warnings.append(warning)


def _execute(
    command: Sequence[str],
    source: str,
    runner: CommandRunner,
    timeout_seconds: float,
    warnings: List[Dict[str, object]],
) -> Optional[str]:
    try:
        result = runner(tuple(command), timeout_seconds)
    except FileNotFoundError as error:
        _warning(
            warnings,
            "COMMAND_NOT_FOUND",
            source,
            "{} command was not found".format(command[0]),
            str(error),
        )
        return None
    except (subprocess.TimeoutExpired, TimeoutError) as error:
        _warning(
            warnings,
            "COMMAND_TIMEOUT",
            source,
            "{} command timed out after {} seconds".format(
                command[0], timeout_seconds
            ),
            str(error),
        )
        return None
    except OSError as error:
        _warning(
            warnings,
            "COMMAND_ERROR",
            source,
            "{} command could not be executed".format(command[0]),
            str(error),
        )
        return None
    except Exception as error:
        _warning(
            warnings,
            "COMMAND_ERROR",
            source,
            "{} command runner failed".format(command[0]),
            "{}: {}".format(type(error).__name__, error),
        )
        return None

    if (
        not isinstance(result.returncode, int)
        or not isinstance(result.stdout, str)
        or not isinstance(result.stderr, str)
    ):
        _warning(
            warnings,
            "COMMAND_OUTPUT_INVALID",
            source,
            "{} command returned an invalid result".format(command[0]),
        )
        return None
    if result.returncode != 0:
        _warning(
            warnings,
            "COMMAND_FAILED",
            source,
            "{} command exited with status {}".format(
                command[0], result.returncode
            ),
            result.stderr,
        )
        return None
    return result.stdout


def _default_python(python_path: str) -> Dict[str, object]:
    return {
        "path": python_path,
        "version": None,
        "venv": {"active": False, "prefix": None},
        "conda": {"active": False, "prefix": None, "name": None},
    }


def _default_torch() -> Dict[str, object]:
    return {
        "installed": False,
        "version": None,
        "cuda_available": False,
        "cuda_version": None,
        "cudnn_version": None,
    }


def _python_probe(
    python_path: str,
    runner: CommandRunner,
    timeout_seconds: float,
    warnings: List[Dict[str, object]],
) -> Tuple[Dict[str, object], Dict[str, object]]:
    python_data = _default_python(python_path)
    torch_data = _default_torch()
    output = _execute(
        (python_path, "-c", PYTHON_PROBE_SCRIPT),
        "python",
        runner,
        timeout_seconds,
        warnings,
    )
    if output is None:
        return python_data, torch_data

    try:
        payload = json.loads(output)
        parsed_python = payload["python"]
        parsed_torch = payload["torch"]
        probe_errors = payload.get("probe_errors", [])
        if not isinstance(parsed_python, dict) or not isinstance(parsed_torch, dict):
            raise ValueError("python and torch entries must be objects")
        if not isinstance(parsed_python.get("path"), str) or not isinstance(
            parsed_python.get("version"), str
        ):
            raise ValueError("python path and version must be strings")
        if not isinstance(parsed_python.get("venv"), dict) or not isinstance(
            parsed_python.get("conda"), dict
        ):
            raise ValueError("venv and conda entries must be objects")
        if not isinstance(parsed_torch.get("installed"), bool) or not isinstance(
            parsed_torch.get("cuda_available"), bool
        ):
            raise ValueError("torch installed and cuda_available must be booleans")
        if not isinstance(probe_errors, list) or not all(
            isinstance(item, str) for item in probe_errors
        ):
            raise ValueError("probe_errors must be a string array")
    except (json.JSONDecodeError, KeyError, TypeError, ValueError) as error:
        _warning(
            warnings,
            "PYTHON_OUTPUT_INVALID",
            "python",
            "Python probe returned invalid JSON data",
            str(error),
        )
        return python_data, torch_data

    python_data = parsed_python
    torch_data = parsed_torch
    if not torch_data["installed"]:
        _warning(
            warnings,
            "TORCH_NOT_INSTALLED",
            "python",
            "PyTorch is not installed in the selected Python environment",
        )
    for error in probe_errors:
        _warning(
            warnings,
            "TORCH_PROBE_FAILED",
            "python",
            "Part of the PyTorch environment probe failed",
            error,
        )
    return python_data, torch_data


def _optional_integer(value: str) -> Optional[int]:
    normalized = value.strip()
    if normalized.lower() in {"", "n/a", "not supported", "[not supported]"}:
        return None
    return int(normalized)


def _parse_gpu_csv(output: str) -> List[Dict[str, object]]:
    rows = list(csv.reader(io.StringIO(output), skipinitialspace=True, strict=True))
    if not rows:
        raise ValueError("GPU query returned no rows")

    gpus: List[Dict[str, object]] = []
    for line_number, row in enumerate(rows, start=1):
        if len(row) != 7:
            raise ValueError(
                "GPU CSV row {} has {} columns instead of 7".format(
                    line_number, len(row)
                )
            )
        index, name, uuid, total, used, free, utilization = (
            value.strip() for value in row
        )
        if not name or not uuid:
            raise ValueError("GPU CSV row {} has an empty name or UUID".format(line_number))
        gpus.append(
            {
                "index": int(index),
                "name": name,
                "uuid": uuid,
                "memory_total_mb": _optional_integer(total),
                "memory_used_mb": _optional_integer(used),
                "memory_free_mb": _optional_integer(free),
                "utilization_percent": _optional_integer(utilization),
                "processes": [],
            }
        )
    return sorted(gpus, key=lambda gpu: int(gpu["index"]))


def _parse_process_csv(output: str) -> List[Dict[str, object]]:
    if not output.strip() or output.strip().lower() == "no running processes found":
        return []
    rows = csv.reader(io.StringIO(output), skipinitialspace=True, strict=True)
    processes: List[Dict[str, object]] = []
    for line_number, row in enumerate(rows, start=1):
        if len(row) != 4:
            raise ValueError(
                "process CSV row {} has {} columns instead of 4".format(
                    line_number, len(row)
                )
            )
        uuid, pid, name, used_memory = (value.strip() for value in row)
        if not uuid or not name:
            raise ValueError(
                "process CSV row {} has an empty GPU UUID or name".format(
                    line_number
                )
            )
        processes.append(
            {
                "gpu_uuid": uuid,
                "pid": int(pid),
                "name": name,
                "used_memory_mb": _optional_integer(used_memory),
            }
        )
    return processes


def _gpu_probe(
    gpu_index: Optional[int],
    runner: CommandRunner,
    timeout_seconds: float,
    warnings: List[Dict[str, object]],
) -> List[Dict[str, object]]:
    gpu_command = [
        "nvidia-smi",
        "--query-gpu=index,name,uuid,memory.total,memory.used,memory.free,utilization.gpu",
        "--format=csv,noheader,nounits",
    ]
    process_command = [
        "nvidia-smi",
        "--query-compute-apps=gpu_uuid,pid,process_name,used_gpu_memory",
        "--format=csv,noheader,nounits",
    ]
    if gpu_index is not None:
        selector = "--id={}".format(gpu_index)
        gpu_command.append(selector)
        process_command.append(selector)

    gpu_output = _execute(
        gpu_command, "nvidia-smi.gpus", runner, timeout_seconds, warnings
    )
    if gpu_output is None:
        return []
    try:
        gpus = _parse_gpu_csv(gpu_output)
    except (csv.Error, TypeError, ValueError) as error:
        _warning(
            warnings,
            "NVIDIA_SMI_OUTPUT_INVALID",
            "nvidia-smi.gpus",
            "nvidia-smi returned invalid GPU CSV data",
            str(error),
        )
        return []

    process_output = _execute(
        process_command,
        "nvidia-smi.processes",
        runner,
        timeout_seconds,
        warnings,
    )
    if process_output is None:
        return gpus
    try:
        processes = _parse_process_csv(process_output)
    except (csv.Error, TypeError, ValueError) as error:
        _warning(
            warnings,
            "NVIDIA_SMI_OUTPUT_INVALID",
            "nvidia-smi.processes",
            "nvidia-smi returned invalid process CSV data",
            str(error),
        )
        return gpus

    by_uuid = {str(gpu["uuid"]): gpu for gpu in gpus}
    for process in processes:
        gpu = by_uuid.get(str(process.pop("gpu_uuid")))
        if gpu is not None:
            gpu_processes = gpu["processes"]
            if isinstance(gpu_processes, list):
                gpu_processes.append(process)
    for gpu in gpus:
        gpu_processes = gpu["processes"]
        if isinstance(gpu_processes, list):
            gpu_processes.sort(key=lambda process: int(process["pid"]))
    return gpus


def probe_environment(
    python_executable: PathValue,
    allowed_python_executables: Iterable[PathValue],
    *,
    gpu_index: Optional[int] = None,
    command_runner: Optional[CommandRunner] = None,
    timeout_seconds: float = 5.0,
) -> Dict[str, object]:
    if gpu_index is not None and (
        isinstance(gpu_index, bool)
        or not isinstance(gpu_index, int)
        or gpu_index < 0
    ):
        raise ValueError("gpu_index must be a non-negative integer")
    if timeout_seconds <= 0:
        raise ValueError("timeout_seconds must be positive")

    python_path = _allowed_python_path(
        python_executable, allowed_python_executables
    )
    runner = run_command if command_runner is None else command_runner
    warnings: List[Dict[str, object]] = []
    python_data, torch_data = _python_probe(
        python_path, runner, timeout_seconds, warnings
    )
    gpus = _gpu_probe(gpu_index, runner, timeout_seconds, warnings)
    return {
        "python": python_data,
        "torch": torch_data,
        "gpus": gpus,
        "warnings": warnings,
    }
