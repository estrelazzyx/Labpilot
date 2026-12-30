import json
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

CLIENT_HEADERS = {"Authorization": "Bearer test-token", "X-LabPilot-Client": "pi-extension"}


ORIGINAL = "def value():\n    return 1\n"
PROPOSED = "def value():\n    return 2\n"


def test_patch_http_workflow_enforces_test_smoke_apply_and_rollback(
    tmp_path: Path,
) -> None:
    root = tmp_path / "workspace"
    project = root / "project"
    tests = project / "tests"
    tests.mkdir(parents=True)
    (project / "module.py").write_text(ORIGINAL, encoding="utf-8")
    (project / "smoke.py").write_text(
        "from module import value\n"
        "assert value() == 2\n"
        "print('epoch=1 train_loss=.5')\n",
        encoding="utf-8",
    )
    (tests / "test_module.py").write_text(
        "from module import value\n\n"
        "def test_value():\n"
        "    assert value() == 2\n",
        encoding="utf-8",
    )
    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": json.dumps([str(root)]),
            "LABPILOT_ALLOWED_PYTHONS": json.dumps([sys.executable]),
            "LABPILOT_ALLOW_CPU_SMOKE": "true",
            "LABPILOT_ALLOWED_HOSTS": '["testserver"]',
            "LABPILOT_API_TOKEN": "test-token",
        }
    )

    with TestClient(create_app(settings), headers=CLIENT_HEADERS) as client:
        project_id = client.post(
            "/projects/scan", json={"project_path": str(project)}
        ).json()["project_id"]
        analysis = client.post(
            "/api/v1/patches/analyze",
            json={"project_id": project_id, "relative_path": "module.py"},
        )
        source = client.post(
            "/api/v1/patches/source",
            json={"project_id": project_id, "relative_path": "module.py"},
        )
        outside = client.post(
            "/api/v1/patches/source",
            json={"project_id": project_id, "relative_path": "../module.py"},
        )
        stale_draft = client.post(
            "/api/v1/patches",
            json={
                "project_id": project_id, "relative_path": "module.py",
                "proposed_content": PROPOSED, "reason": "Stale draft",
                "expected_sha256": "a" * 64,
            },
        )
        proposed = client.post(
            "/api/v1/patches",
            json={
                "project_id": project_id,
                "relative_path": "module.py",
                "proposed_content": PROPOSED,
                "reason": "Exercise the approved patch pipeline.",
                "expected_sha256": source.json()["sha256"],
            },
        )
        patch_id = proposed.json()["id"]
        fetched = client.get("/api/v1/patches/{}".format(patch_id))
        preview = client.get("/api/v1/patches/{}/preview".format(patch_id))
        premature = client.post(
            "/api/v1/patches/{}/apply".format(patch_id), json={}
        )
        validation = client.post(
            "/api/v1/patches/{}/validate".format(patch_id),
            json={"syntax_check": True},
        )
        test = client.post(
            "/api/v1/patches/{}/test".format(patch_id),
            json={
                "command_args": [
                    sys.executable,
                    "-m",
                    "pytest",
                    "tests/test_module.py",
                ],
                "timeout_seconds": 10,
            },
        )
        smoke = client.post(
            "/api/v1/patches/{}/smoke".format(patch_id),
            json={
                "python_path": sys.executable,
                "train_entry": "smoke.py",
                "command_args": [],
                "environment": {},
                "timeout_seconds": 10,
            },
        )
        apply_request = client.post(
            "/api/v1/patches/{}/apply".format(patch_id), json={}
        )
        apply_id = apply_request.json()["approval"]["id"]
        client.post(
            "/api/v1/approvals/{}/decision".format(apply_id),
            json={"approved": True, "reason": "Apply the verified patch."},
        )
        applied = client.post(
            "/api/v1/patches/{}/apply".format(patch_id),
            json={"approval_id": apply_id},
        )
        rollback_request = client.post(
            "/api/v1/patches/{}/rollback".format(patch_id), json={}
        )
        rollback_id = rollback_request.json()["approval"]["id"]
        client.post(
            "/api/v1/approvals/{}/decision".format(rollback_id),
            json={"approved": True, "reason": "Restore the previous version."},
        )
        rolled_back = client.post(
            "/api/v1/patches/{}/rollback".format(patch_id),
            json={"approval_id": rollback_id},
        )

    assert analysis.status_code == 200
    assert analysis.json()["functions"] == ["value"]
    assert source.status_code == 200 and source.json()["content"] == ORIGINAL
    assert outside.status_code == 422
    assert stale_draft.status_code == 409
    assert proposed.status_code == 200
    assert fetched.status_code == 200
    assert preview.status_code == 200
    assert "original_content" not in proposed.json()
    assert "proposed_content" not in proposed.json()
    assert "original_content" not in fetched.json()
    assert "proposed_content" not in fetched.json()
    assert "original_content" not in preview.json()
    assert "proposed_content" not in preview.json()
    assert "return 1" in preview.json()["diff_text"]
    assert premature.status_code == 409
    assert validation.json()["status"] == "VALIDATED"
    assert test.json()["status"] == "TESTED"
    assert smoke.json()["status"] == "SMOKE_PASSED"
    assert apply_request.json()["status"] == "PENDING_APPLY_APPROVAL"
    assert applied.json()["status"] == "APPLIED"
    assert rolled_back.json()["status"] == "ROLLED_BACK"
    assert (project / "module.py").read_text(encoding="utf-8") == ORIGINAL
