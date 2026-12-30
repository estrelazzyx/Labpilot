import json
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.environment import CommandResult
from app.main import create_app

CLIENT_HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}


def test_environment_and_gpu_routes_return_structured_probe(
    tmp_path: Path,
    monkeypatch,
) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": json.dumps([str(root)]),
            "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
            "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )
    python_path = str(Path(sys.executable).resolve())
    python_payload = json.dumps(
        {
            "python": {
                "path": python_path,
                "version": "3.11.9",
                "venv": {"active": True, "prefix": str(Path(sys.executable).parent)},
                "conda": {"active": False, "prefix": None, "name": None},
            },
            "torch": {
                "installed": True,
                "version": "2.7.0",
                "cuda_available": True,
                "cuda_version": "12.8",
                "cudnn_version": 90501,
            },
            "probe_errors": [],
        }
    )

    def runner(command, timeout_seconds):
        if command[0] == python_path:
            return CommandResult(0, python_payload, "")
        if str(command[1]).startswith("--query-gpu="):
            return CommandResult(
                0,
                "0, NVIDIA RTX 4090, GPU-a, 24564, 1024, 23540, 10\n",
                "",
            )
        return CommandResult(0, "GPU-a, 123, python, 512\n", "")

    monkeypatch.setattr("app.environment.run_command", runner)
    with TestClient(create_app(settings), headers=CLIENT_HEADERS) as client:
        environment = client.post(
            "/api/v1/environment/inspect",
            json={"python_path": sys.executable, "gpu_index": 0},
        )
        gpu = client.get("/api/v1/environment/gpu?gpu_index=0")
        invalid = client.post(
            "/api/v1/environment/inspect",
            json={"python_path": str(tmp_path / "unknown-python")},
        )

    assert environment.status_code == 200
    assert environment.json()["torch"]["cuda_available"] is True
    assert environment.json()["gpus"][0]["name"] == "NVIDIA RTX 4090"
    assert gpu.status_code == 200
    assert gpu.json()["gpus"][0]["processes"][0]["pid"] == 123
    assert invalid.status_code == 422
    assert invalid.json()["error_code"] == "ENVIRONMENT_REQUEST_INVALID"
