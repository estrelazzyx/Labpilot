import hashlib
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Dict, Tuple

import pytest

from app.config import Settings
from app.database import Database
from app.errors import ApiError
from app.experiments import decide_approval, request_approval
from app.patches import (
    PATCH_APPLIED,
    PATCH_PENDING_APPLY,
    PATCH_PENDING_ROLLBACK,
    PATCH_ROLLED_BACK,
    PATCH_SMOKE_PASSED,
    PATCH_TESTED,
    PATCH_VALIDATED,
    analyze_code,
    apply_patch,
    get_patch,
    preview_patch,
    propose_patch,
    rollback_patch,
    smoke_patch,
    test_patch as run_patch_test,
    validate_patch,
)


ORIGINAL = "def value():\n    return 1\n"
PROPOSED = "def value():\n    return 2\n"


def create_context(tmp_path: Path) -> Tuple[Database, Settings, Path]:
    project = tmp_path / "project"
    project.mkdir()
    (project / "module.py").write_text(ORIGINAL, encoding="utf-8")
    tests = project / "tests"
    tests.mkdir()
    (tests / "test_module.py").write_text(
        "from module import value\n\n\ndef test_value():\n    assert value() == 2\n",
        encoding="utf-8",
    )

    state = tmp_path / "state"
    settings = Settings(
        state_dir=state,
        database_path=state / "labpilot.sqlite3",
        allowed_roots=(project,),
        allowed_python_executables=(Path(sys.executable).resolve(),),
        scan_max_files=100,
        scan_max_file_bytes=1024 * 1024,
        approval_ttl_seconds=300,
        run_timeout_seconds=30,
        max_output_bytes=4096,
        worker_poll_interval_ms=10,
        allow_cpu_smoke=True,
        allowed_hosts=("testserver",),
    )
    settings.create_state_dir()
    database = Database(settings.database_path)
    database.initialize()
    with database.connect() as connection:
        columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(patches)").fetchall()
        }
    if "smoke_json" not in columns:
        database.execute("ALTER TABLE patches ADD COLUMN smoke_json TEXT")
    database.save_project(
        {
            "project_id": "project_test",
            "name": "project",
            "path": str(project),
            "framework": "unknown",
            "train_entries": [],
            "model_files": [],
            "config_files": [],
            "dataset_files": [],
            "checkpoint_dirs": [],
            "evaluation_files": [],
            "dependency_files": [],
            "scanned_file_count": 2,
            "truncated": False,
        }
    )
    return database, settings, project


def proposed_patch(
    database: Database, settings: Settings, relative_path: str = "module.py"
) -> Dict[str, object]:
    patch = propose_patch(
        database,
        settings,
        "project_test",
        relative_path,
        PROPOSED,
        "Fix the returned value.",
    )
    validation = validate_patch(database, str(patch["id"]))
    assert validation["status"] == PATCH_VALIDATED
    return get_patch(database, str(patch["id"]))


def create_tested_patch(database: Database, settings: Settings) -> Dict[str, object]:
    patch = proposed_patch(database, settings)
    result = run_patch_test(
        database,
        settings,
        str(patch["id"]),
        [sys.executable, "-m", "pytest", "tests/test_module.py"],
    )
    assert result["status"] == PATCH_TESTED
    return get_patch(database, str(patch["id"]))


def create_smoke_ready_patch(database: Database, settings: Settings) -> Dict[str, object]:
    patch = create_tested_patch(database, settings)
    result = smoke_patch(
        database,
        settings,
        str(patch["id"]),
        sys.executable,
        "module.py",
        [],
        {},
    )
    assert result["status"] == PATCH_SMOKE_PASSED
    return get_patch(database, str(patch["id"]))


def approve(database: Database, approval: Dict[str, object]) -> None:
    decided = decide_approval(database, str(approval["id"]), True, "approved")
    assert decided["status"] == "APPROVED"


def request_and_apply(
    database: Database, settings: Settings, patch_id: str
) -> Dict[str, object]:
    requested = apply_patch(database, settings, patch_id)
    approve(database, dict(requested["approval"]))
    return apply_patch(
        database,
        settings,
        patch_id,
        str(dict(requested["approval"])["id"]),
    )


def test_propose_preview_and_validate_do_not_write_project(tmp_path: Path) -> None:
    database, settings, project = create_context(tmp_path)

    patch = propose_patch(
        database,
        settings,
        "project_test",
        "module.py",
        PROPOSED,
        "Fix the returned value.",
    )
    preview = preview_patch(database, str(patch["id"]))
    validation = validate_patch(database, str(patch["id"]), syntax_check=False)

    assert patch["original_sha256"] == hashlib.sha256(ORIGINAL.encode()).hexdigest()
    assert patch["proposed_sha256"] == hashlib.sha256(PROPOSED.encode()).hexdigest()
    assert preview["diff_text"].startswith("--- a/module.py\n+++ b/module.py\n")
    assert "-    return 1" in str(preview["diff_text"])
    assert "+    return 2" in str(preview["diff_text"])
    assert validation == {
        "patch_id": patch["id"],
        "status": PATCH_VALIDATED,
        "validation": {
            "valid": True,
            "validator": "utf-8 text",
            "syntax_check_requested": False,
            "errors": [],
        },
    }
    assert (project / "module.py").read_text(encoding="utf-8") == ORIGINAL


def test_propose_rejects_traversal_and_symbolic_links(tmp_path: Path) -> None:
    database, settings, project = create_context(tmp_path)
    outside = tmp_path / "outside.py"
    outside.write_text(ORIGINAL, encoding="utf-8")

    with pytest.raises(ApiError) as traversal:
        propose_patch(
            database,
            settings,
            "project_test",
            "../outside.py",
            PROPOSED,
            "invalid",
        )
    assert traversal.value.error_code == "PATCH_PATH_INVALID"

    link = project / "link.py"
    try:
        link.symlink_to(outside)
    except OSError:
        pytest.skip("symbolic links are not available")
    with pytest.raises(ApiError) as symlink:
        propose_patch(
            database,
            settings,
            "project_test",
            "link.py",
            PROPOSED,
            "invalid",
        )
    assert symlink.value.error_code == "PATCH_SYMLINK_NOT_ALLOWED"
    with pytest.raises(ApiError) as analysis_symlink:
        analyze_code(database, settings, "project_test", "link.py")
    assert analysis_symlink.value.error_code == "PATCH_SYMLINK_NOT_ALLOWED"


def test_validation_records_python_syntax_failure_without_writing(tmp_path: Path) -> None:
    database, settings, project = create_context(tmp_path)
    invalid = "def value(:\n    return 2\n"
    patch = propose_patch(
        database,
        settings,
        "project_test",
        "module.py",
        invalid,
        "Introduce invalid syntax for the validation test.",
    )

    result = validate_patch(database, str(patch["id"]))

    assert result["status"] == "VALIDATION_FAILED"
    assert result["validation"]["valid"] is False
    assert result["validation"]["validator"] == "ast.parse"
    assert result["validation"]["errors"][0]["type"] == "SyntaxError"
    assert (project / "module.py").read_text(encoding="utf-8") == ORIGINAL


def test_validation_can_explicitly_skip_python_syntax_check(tmp_path: Path) -> None:
    database, settings, _ = create_context(tmp_path)
    patch = propose_patch(
        database,
        settings,
        "project_test",
        "module.py",
        "def value(:\n    return 2\n",
        "Exercise validation without a syntax check.",
    )

    result = validate_patch(database, str(patch["id"]), syntax_check=False)

    assert result["status"] == PATCH_VALIDATED
    assert result["validation"] == {
        "valid": True,
        "validator": "utf-8 text",
        "syntax_check_requested": False,
        "errors": [],
    }


def test_patch_tests_only_an_explicit_module_in_an_isolated_mirror(
    tmp_path: Path,
) -> None:
    database, settings, project = create_context(tmp_path)
    patch = proposed_patch(database, settings)
    patch_id = str(patch["id"])

    with pytest.raises(ApiError) as arbitrary_command:
        run_patch_test(
            database,
            settings,
            patch_id,
            [sys.executable, "-c", "print('not pytest')", "tests/test_module.py"],
        )
    assert arbitrary_command.value.error_code == "PATCH_TEST_COMMAND_NOT_ALLOWED"

    result = run_patch_test(
        database,
        settings,
        patch_id,
        [sys.executable, "-m", "pytest", "tests/test_module.py"],
    )

    test_result = dict(result["test"])
    mirror = Path(str(test_result["cwd"]))
    assert result["status"] == PATCH_TESTED
    assert test_result["passed"] is True
    assert test_result["returncode"] == 0
    assert test_result["stdout_truncated"] is False
    assert mirror.is_relative_to(settings.state_dir / "patches")
    assert (mirror / "module.py").read_text(encoding="utf-8") == PROPOSED
    assert (project / "module.py").read_text(encoding="utf-8") == ORIGINAL


def test_analyze_code_returns_ast_summary_without_source(tmp_path: Path) -> None:
    database, settings, project = create_context(tmp_path)
    source = (
        "import os\n"
        "from json import loads\n\n"
        "class Runner:\n"
        "    pass\n\n"
        "async def execute():\n"
        "    return loads('{}')\n"
    )
    (project / "module.py").write_text(source, encoding="utf-8")

    result = analyze_code(database, settings, "project_test", "module.py")

    assert result == {
        "path": "module.py",
        "sha256": hashlib.sha256(source.encode()).hexdigest(),
        "bytes": len(source.encode()),
        "line_count": len(source.splitlines()),
        "syntax_ok": True,
        "imports": ["json", "os"],
        "functions": ["execute"],
        "classes": ["Runner"],
    }
    assert source not in result.values()

    with pytest.raises(ApiError) as traversal:
        analyze_code(database, settings, "project_test", "../outside.py")
    assert traversal.value.error_code == "PATCH_PATH_INVALID"


def test_patch_test_environment_does_not_inherit_secrets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database, settings, _ = create_context(tmp_path)
    patch = proposed_patch(database, settings)
    captured: Dict[str, object] = {}

    def fake_run(command: object, **kwargs: object) -> SimpleNamespace:
        captured["command"] = command
        captured.update(kwargs)
        return SimpleNamespace(returncode=0)

    monkeypatch.setenv("SECRET_TOKEN", "must-not-leak")
    monkeypatch.setattr(subprocess, "run", fake_run)

    result = run_patch_test(
        database,
        settings,
        str(patch["id"]),
        [sys.executable, "-m", "pytest", "tests/test_module.py"],
    )

    assert result["status"] == PATCH_TESTED
    child_environment = dict(captured["env"])
    assert "SECRET_TOKEN" not in child_environment
    assert child_environment["PYTHONNOUSERSITE"] == "1"
    assert child_environment["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] == "1"
    assert captured["shell"] is False


def test_smoke_is_required_isolated_and_rejects_unsafe_inputs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database, settings, project = create_context(tmp_path)
    patch = create_tested_patch(database, settings)
    patch_id = str(patch["id"])

    with pytest.raises(ApiError) as missing_smoke:
        apply_patch(database, settings, patch_id)
    assert missing_smoke.value.error_code == "PATCH_STATUS_INVALID"

    with pytest.raises(ApiError) as external_entry:
        smoke_patch(
            database,
            settings,
            patch_id,
            sys.executable,
            "../outside.py",
            [],
            {},
        )
    assert external_entry.value.error_code == "PATCH_PATH_INVALID"

    with pytest.raises(ApiError) as arbitrary_code:
        smoke_patch(
            database,
            settings,
            patch_id,
            sys.executable,
            "module.py",
            ["-c", "print('unsafe')"],
            {},
        )
    assert arbitrary_code.value.error_code == "PATCH_SMOKE_ARGUMENT_NOT_ALLOWED"

    with pytest.raises(ApiError) as secret:
        smoke_patch(
            database,
            settings,
            patch_id,
            sys.executable,
            "module.py",
            [],
            {"SECRET_TOKEN": "must-not-pass"},
        )
    assert secret.value.error_code == "RUN_ENV_NOT_ALLOWED"

    captured: Dict[str, object] = {}

    def fake_run(command: object, **kwargs: object) -> SimpleNamespace:
        captured["command"] = command
        captured.update(kwargs)
        return SimpleNamespace(returncode=0)

    monkeypatch.setenv("SECRET_TOKEN", "must-not-leak")
    monkeypatch.setattr(subprocess, "run", fake_run)
    result = smoke_patch(
        database,
        settings,
        patch_id,
        sys.executable,
        "module.py",
        ["--mode", "smoke"],
        {"PYTHONHASHSEED": "0"},
    )

    smoke = dict(result["smoke"])
    assert result["status"] == PATCH_SMOKE_PASSED
    assert smoke["passed"] is True
    assert smoke["environment_keys"] == ["PYTHONHASHSEED"]
    assert Path(str(smoke["cwd"])).is_relative_to(settings.state_dir / "patches")
    child_environment = dict(captured["env"])
    assert "SECRET_TOKEN" not in child_environment
    assert child_environment["PYTHONHASHSEED"] == "0"
    assert captured["shell"] is False
    assert (project / "module.py").read_text(encoding="utf-8") == ORIGINAL

    requested = apply_patch(database, settings, patch_id)
    assert requested["status"] == PATCH_PENDING_APPLY


def test_apply_rejects_unapproved_and_mismatched_approval_then_consumes_once(
    tmp_path: Path,
) -> None:
    database, settings, project = create_context(tmp_path)
    patch = create_smoke_ready_patch(database, settings)
    patch_id = str(patch["id"])
    requested = apply_patch(database, settings, patch_id)
    approval = dict(requested["approval"])

    assert requested["status"] == PATCH_PENDING_APPLY
    assert approval["action"] == "apply_patch"
    assert approval["target_id"] == patch_id
    assert approval["digest"] == requested["approval_digest"]
    with pytest.raises(ApiError) as unapproved:
        apply_patch(database, settings, patch_id, str(approval["id"]))
    assert unapproved.value.error_code == "APPROVAL_INVALID"
    assert (project / "module.py").read_text(encoding="utf-8") == ORIGINAL

    mismatched = request_approval(
        database, settings, "apply_patch", patch_id, "wrong-digest"
    )
    approve(database, mismatched)
    with pytest.raises(ApiError) as mismatch:
        apply_patch(database, settings, patch_id, str(mismatched["id"]))
    assert mismatch.value.error_code == "APPROVAL_MISMATCH"
    mismatch_row = database.fetch_one(
        "SELECT consumed_at FROM approvals WHERE id = ?", (mismatched["id"],)
    )
    assert mismatch_row is not None
    assert mismatch_row["consumed_at"] is None

    approve(database, approval)
    applied = apply_patch(database, settings, patch_id, str(approval["id"]))

    assert applied["status"] == PATCH_APPLIED
    assert (project / "module.py").read_text(encoding="utf-8") == PROPOSED
    consumed = database.fetch_one(
        "SELECT consumed_at FROM approvals WHERE id = ?", (approval["id"],)
    )
    assert consumed is not None
    assert consumed["consumed_at"] is not None
    with pytest.raises(ApiError) as reused:
        apply_patch(database, settings, patch_id, str(approval["id"]))
    assert reused.value.error_code == "PATCH_STATUS_INVALID"


def test_apply_detects_source_race_without_consuming_approval(tmp_path: Path) -> None:
    database, settings, project = create_context(tmp_path)
    patch = create_smoke_ready_patch(database, settings)
    patch_id = str(patch["id"])
    requested = apply_patch(database, settings, patch_id)
    approval = dict(requested["approval"])
    approve(database, approval)
    raced_content = "def value():\n    return 99\n"
    (project / "module.py").write_text(raced_content, encoding="utf-8")

    with pytest.raises(ApiError) as raced:
        apply_patch(database, settings, patch_id, str(approval["id"]))

    assert raced.value.error_code == "PATCH_SOURCE_CHANGED"
    assert (project / "module.py").read_text(encoding="utf-8") == raced_content
    row = database.fetch_one(
        "SELECT consumed_at FROM approvals WHERE id = ?", (approval["id"],)
    )
    assert row is not None
    assert row["consumed_at"] is None
    assert get_patch(database, patch_id)["status"] == PATCH_PENDING_APPLY


def test_apply_creates_private_backup_and_rollback_requires_separate_approval(
    tmp_path: Path,
) -> None:
    database, settings, project = create_context(tmp_path)
    patch = create_smoke_ready_patch(database, settings)
    patch_id = str(patch["id"])
    applied = request_and_apply(database, settings, patch_id)
    backup = Path(str(applied["backup_path"]))

    assert backup.parent == settings.state_dir / "patches" / patch_id
    assert backup.read_bytes() == ORIGINAL.encode()
    assert os.stat(str(backup)).st_mode & 0o777 == 0o600
    rollback_request = rollback_patch(database, settings, patch_id)
    rollback_approval = dict(rollback_request["approval"])
    assert rollback_request["status"] == PATCH_PENDING_ROLLBACK
    assert rollback_approval["action"] == "rollback_patch"
    assert rollback_approval["target_id"] == patch_id

    with pytest.raises(ApiError) as unapproved:
        rollback_patch(database, settings, patch_id, str(rollback_approval["id"]))
    assert unapproved.value.error_code == "APPROVAL_INVALID"
    assert (project / "module.py").read_text(encoding="utf-8") == PROPOSED

    approve(database, rollback_approval)
    rolled_back = rollback_patch(
        database, settings, patch_id, str(rollback_approval["id"])
    )

    assert rolled_back["status"] == PATCH_ROLLED_BACK
    assert (project / "module.py").read_text(encoding="utf-8") == ORIGINAL
    assert backup.exists()
    assert backup.read_bytes() == ORIGINAL.encode()


def test_rollback_detects_current_file_race(tmp_path: Path) -> None:
    database, settings, project = create_context(tmp_path)
    patch = create_smoke_ready_patch(database, settings)
    patch_id = str(patch["id"])
    request_and_apply(database, settings, patch_id)
    requested = rollback_patch(database, settings, patch_id)
    approval = dict(requested["approval"])
    approve(database, approval)
    raced_content = "def value():\n    return 3\n"
    (project / "module.py").write_text(raced_content, encoding="utf-8")

    with pytest.raises(ApiError) as raced:
        rollback_patch(database, settings, patch_id, str(approval["id"]))

    assert raced.value.error_code == "PATCH_SOURCE_CHANGED"
    assert (project / "module.py").read_text(encoding="utf-8") == raced_content
    row = database.fetch_one(
        "SELECT consumed_at FROM approvals WHERE id = ?", (approval["id"],)
    )
    assert row is not None
    assert row["consumed_at"] is None
    assert get_patch(database, patch_id)["status"] == PATCH_PENDING_ROLLBACK
