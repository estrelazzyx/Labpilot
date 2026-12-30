from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def create_client(tmp_path: Path, base_url: str = "http://127.0.0.1:8080") -> TestClient:
    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_HOSTS": '["127.0.0.1"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )
    return TestClient(create_app(settings), base_url=base_url)


def test_mutating_request_requires_bearer_token(tmp_path: Path) -> None:
    with create_client(tmp_path) as client:
        missing = client.post("/api/v1/projects/scan", json={"project_path": "/x"})
        static_only = client.post(
            "/api/v1/projects/scan",
            json={"project_path": "/x"},
            headers={"X-LabPilot-Client": "pi-extension"},
        )
        allowed = client.post(
            "/api/v1/projects/scan",
            json={"project_path": "/x"},
            headers={"Authorization": "Bearer test-token"},
        )

    assert missing.status_code == 401
    assert static_only.status_code == 401
    assert allowed.status_code in {200, 403, 404, 422}
    assert missing.json()["error_code"] == "API_AUTH_REQUIRED"
    assert "test-token" not in missing.text


def test_invalid_token_is_rejected(tmp_path: Path) -> None:
    with create_client(tmp_path) as client:
        response = client.post(
            "/api/v1/projects/scan",
            json={"project_path": "/x"},
            headers={"Authorization": "Bearer wrong"},
        )

    assert response.status_code == 401
    assert response.json()["error_code"] == "API_AUTH_REQUIRED"
    assert "wrong" not in response.text


def test_request_from_unexpected_host_is_rejected(tmp_path: Path) -> None:
    with create_client(tmp_path, base_url="http://rebound.example:8080") as client:
        response = client.get("/health")

    assert response.status_code == 403
    assert response.json()["error_code"] == "HOST_NOT_ALLOWED"

    with create_client(tmp_path) as client:
        health = client.get("/health")

    assert health.status_code == 200
