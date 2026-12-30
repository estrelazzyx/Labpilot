from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

CLIENT_HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}


def create_client(tmp_path: Path) -> TestClient:
    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )
    return TestClient(create_app(settings), headers=CLIENT_HEADERS)


def test_health_initializes_and_checks_sqlite(tmp_path: Path) -> None:
    with create_client(tmp_path) as client:
        response = client.get("/health")
        versioned_response = client.get("/api/v1/health")

    expected = {
        "status": "ok",
        "database": "ok",
        "database_path": str((tmp_path / "state" / "labpilot.sqlite3").resolve()),
    }
    assert response.status_code == 200
    assert response.json() == expected
    assert versioned_response.status_code == 200
    assert versioned_response.json() == expected
    assert (tmp_path / "state" / "labpilot.sqlite3").is_file()


def test_health_returns_structured_database_error(tmp_path: Path) -> None:
    with create_client(tmp_path) as client:
        database = client.app.state.database
        database.check = lambda: (_ for _ in ()).throw(RuntimeError("private failure"))
        response = client.get("/health")

    assert response.status_code == 503
    assert response.json() == {
        "error_code": "DATABASE_UNAVAILABLE",
        "message": "The SQLite database is unavailable.",
        "details": {"database_path": str(database.path)},
        "suggestion": (
            "Check that LABPILOT_STATE_DIR is writable and the database file is valid."
        ),
    }
    assert "private failure" not in response.text


def test_unknown_route_uses_standard_error_shape(tmp_path: Path) -> None:
    with create_client(tmp_path) as client:
        response = client.get("/missing")

    assert response.status_code == 404
    assert response.json() == {
        "error_code": "NOT_FOUND",
        "message": "The requested resource was not found.",
        "details": {},
        "suggestion": "Check the request path and resource identifier.",
    }
