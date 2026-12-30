from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

CLIENT_HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}


def create_client(tmp_path: Path, allowed_root: Path) -> TestClient:
    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": '["{}"]'.format(allowed_root),
            "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )
    return TestClient(create_app(settings), headers=CLIENT_HEADERS)


def create_project(root: Path) -> Path:
    project = root / "SimKD"
    (project / "models").mkdir(parents=True)
    (project / "configs").mkdir()
    (project / "train.py").write_text(
        "import torch\ndef train(): pass\nif __name__ == '__main__': train()\n",
        encoding="utf-8",
    )
    (project / "models" / "student.py").write_text(
        "import torch\nclass Student(torch.nn.Module): pass\n", encoding="utf-8"
    )
    (project / "configs" / "smoke.yaml").write_text("epochs: 1\n", encoding="utf-8")
    return project


def test_scan_and_read_persisted_project_profile(tmp_path: Path) -> None:
    allowed_root = tmp_path / "workspace"
    allowed_root.mkdir()
    project = create_project(allowed_root)

    with create_client(tmp_path, allowed_root) as client:
        scan_response = client.post(
            "/projects/scan",
            json={"project_path": str(project), "scan_depth": 4},
        )
        project_id = scan_response.json()["project_id"]
        read_response = client.get("/projects/{}".format(project_id))
        versioned_response = client.get("/api/v1/projects/{}".format(project_id))

    assert scan_response.status_code == 200
    assert scan_response.json()["framework"] == "pytorch"
    assert scan_response.json()["git_remote"] is None
    assert scan_response.json()["current_commit"] is None
    assert scan_response.json()["train_entries"][0]["file"] == "train.py"
    assert read_response.status_code == 200
    assert read_response.json() == scan_response.json()
    assert versioned_response.json() == scan_response.json()


def test_rescan_updates_project_profile(tmp_path: Path) -> None:
    allowed_root = tmp_path / "workspace"
    allowed_root.mkdir()
    project = create_project(allowed_root)

    with create_client(tmp_path, allowed_root) as client:
        first = client.post("/projects/scan", json={"project_path": str(project)})
        (project / "evaluate.py").write_text("def evaluate(): pass\n", encoding="utf-8")
        second = client.post("/projects/scan", json={"project_path": str(project)})
        stored = client.get("/projects/{}".format(first.json()["project_id"]))

    assert second.json()["project_id"] == first.json()["project_id"]
    assert second.json()["evaluation_files"] == ["evaluate.py"]
    assert stored.json() == second.json()


def test_scan_rejects_project_outside_allowed_root(tmp_path: Path) -> None:
    allowed_root = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed_root.mkdir()
    outside.mkdir()

    with create_client(tmp_path, allowed_root) as client:
        response = client.post("/projects/scan", json={"project_path": str(outside)})

    assert response.status_code == 403
    assert response.json()["error_code"] == "PROJECT_PATH_NOT_ALLOWED"
    assert response.json()["details"] == {"project_path": str(outside)}


def test_scan_rejects_unsupported_patterns(tmp_path: Path) -> None:
    allowed_root = tmp_path / "workspace"
    allowed_root.mkdir()
    project = create_project(allowed_root)

    with create_client(tmp_path, allowed_root) as client:
        response = client.post(
            "/projects/scan",
            json={"project_path": str(project), "include_patterns": ["*"]},
        )

    assert response.status_code == 422
    assert response.json() == {
        "error_code": "SCAN_PATTERN_NOT_ALLOWED",
        "message": "include_patterns contains unsupported patterns.",
        "details": {"unsupported_patterns": ["*"]},
        "suggestion": "Use only *.py, *.yaml, *.yml, *.json, and *.toml.",
    }


def test_missing_project_returns_standard_error(tmp_path: Path) -> None:
    allowed_root = tmp_path / "workspace"
    allowed_root.mkdir()

    with create_client(tmp_path, allowed_root) as client:
        response = client.get("/projects/project_missing")

    assert response.status_code == 404
    assert response.json()["error_code"] == "PROJECT_NOT_FOUND"
