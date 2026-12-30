import argparse
import json
import os
import sys
import time
from typing import Dict, Optional
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


TERMINAL_STATUSES = {"SUCCEEDED", "FAILED", "CANCELLED", "TIMEOUT"}


def request_json(
    base_url: str,
    method: str,
    path: str,
    payload: Optional[Dict[str, object]] = None,
) -> Dict[str, object]:
    body = None
    headers = {
        "Accept": "application/json",
        "Authorization": "Bearer " + os.environ["LABPILOT_API_TOKEN"],
        "X-LabPilot-Client": "pi-extension",
    }
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = Request(base_url.rstrip("/") + path, data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=30) as response:
            result = json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        message = error.read().decode("utf-8", errors="replace")
        raise RuntimeError("{} {} failed: {}".format(method, path, message)) from error
    except URLError as error:
        raise RuntimeError("LabPilot API is unavailable: {}".format(error.reason)) from error
    if not isinstance(result, dict):
        raise RuntimeError("{} {} returned a non-object response".format(method, path))
    return result


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run LabPilot acceptance against a real Windows NVIDIA host."
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:8080/api/v1")
    parser.add_argument("--project", required=True)
    parser.add_argument("--python", required=True)
    parser.add_argument("--train-entry", required=True)
    parser.add_argument("--gpu", type=int, default=0)
    parser.add_argument("--timeout", type=int, default=900)
    parser.add_argument("train_args", nargs="*")
    arguments = parser.parse_args()

    environment = request_json(
        arguments.base_url,
        "POST",
        "/environment/inspect",
        {
            "python_path": arguments.python,
            "gpu_index": arguments.gpu,
            "timeout_seconds": 15,
        },
    )
    torch = environment.get("torch")
    gpus = environment.get("gpus")
    if not isinstance(torch, dict) or torch.get("cuda_available") is not True:
        raise RuntimeError("PyTorch reports CUDA unavailable")
    if not isinstance(gpus, list) or not any(
        isinstance(gpu, dict) and gpu.get("index") == arguments.gpu for gpu in gpus
    ):
        raise RuntimeError("The requested NVIDIA GPU was not reported by nvidia-smi")

    project = request_json(
        arguments.base_url,
        "POST",
        "/projects/scan",
        {"project_path": arguments.project},
    )
    experiment = request_json(
        arguments.base_url,
        "POST",
        "/experiments",
        {
            "project_id": project["project_id"],
            "name": "windows-nvidia-acceptance",
            "objective": "Verify a real NVIDIA smoke run on the local Windows host.",
            "config": {"acceptance": True},
        },
    )
    run_config = {
        "python_path": arguments.python,
        "train_entry": arguments.train_entry,
        "command_args": arguments.train_args,
        "gpu_id": arguments.gpu,
        "seed": 42,
        "environment": {},
        "run_kind": "smoke",
    }
    validation = request_json(
        arguments.base_url,
        "POST",
        "/experiments/{}/validate".format(experiment["id"]),
        run_config,
    )
    if validation.get("status") != "VALIDATED":
        raise RuntimeError("Run validation did not succeed")
    draft = request_json(
        arguments.base_url,
        "POST",
        "/experiments/{}/runs".format(experiment["id"]),
        run_config,
    )
    approval = draft.get("approval")
    if not isinstance(approval, dict):
        raise RuntimeError("Run draft did not return a backend approval")
    if not sys.stdin.isatty():
        raise RuntimeError("Interactive approval is required before the NVIDIA smoke run")
    prompt = (
        "Approve run {} on GPU {} with entry {}? Type APPROVE: "
        .format(draft["id"], arguments.gpu, arguments.train_entry)
    )
    if input(prompt).strip() != "APPROVE":
        request_json(
            arguments.base_url,
            "POST",
            "/approvals/{}/decision".format(approval["id"]),
            {"approved": False, "reason": "Windows acceptance was not approved."},
        )
        raise RuntimeError("NVIDIA smoke run was not approved")
    request_json(
        arguments.base_url,
        "POST",
        "/approvals/{}/decision".format(approval["id"]),
        {"approved": True, "reason": "Explicit Windows NVIDIA acceptance run."},
    )
    request_json(
        arguments.base_url,
        "POST",
        "/runs/{}/submit".format(draft["id"]),
        {"approval_id": approval["id"]},
    )

    deadline = time.monotonic() + arguments.timeout
    status: Dict[str, object] = {}
    while time.monotonic() < deadline:
        status = request_json(
            arguments.base_url, "GET", "/runs/{}".format(draft["id"])
        )
        if status.get("status") in TERMINAL_STATUSES:
            break
        time.sleep(1)
    if status.get("status") != "SUCCEEDED":
        raise RuntimeError(
            "NVIDIA smoke run did not succeed: {}".format(
                json.dumps(status, ensure_ascii=False)
            )
        )
    metrics = status.get("metrics")
    if not isinstance(metrics, list) or not metrics:
        raise RuntimeError("NVIDIA smoke run recorded no metrics")
    if not any(
        isinstance(metric, dict) and metric.get("gpu_memory_mb") is not None
        for metric in metrics
    ):
        raise RuntimeError("NVIDIA smoke run recorded no GPU memory samples")
    print(json.dumps({"environment": environment, "run": status}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
