from pathlib import Path

import pytest

from app.config import Settings


def test_settings_resolve_absolute_state_directory(tmp_path: Path) -> None:
    settings = Settings.from_env({"LABPILOT_STATE_DIR": str(tmp_path)})

    assert settings.state_dir == tmp_path.resolve()
    assert settings.database_path == tmp_path.resolve() / "labpilot.sqlite3"
    assert settings.api_token is None


def test_settings_reject_relative_state_directory() -> None:
    with pytest.raises(ValueError, match="must be an absolute path"):
        Settings.from_env({"LABPILOT_STATE_DIR": "relative/state"})


def test_create_state_directory_uses_private_permissions(tmp_path: Path) -> None:
    state_dir = tmp_path / "state"
    settings = Settings.from_env({"LABPILOT_STATE_DIR": str(state_dir)})

    settings.create_state_dir()

    assert state_dir.is_dir()
    assert state_dir.stat().st_mode & 0o777 == 0o700


def test_settings_parse_allowed_roots_and_scan_limits(tmp_path: Path) -> None:
    allowed = tmp_path / "projects"
    allowed.mkdir()

    settings = Settings.from_env(
        {
            "LABPILOT_STATE_DIR": str(tmp_path / "state"),
            "LABPILOT_ALLOWED_ROOTS": '["{}"]'.format(allowed),
            "LABPILOT_SCAN_MAX_FILES": "42",
            "LABPILOT_SCAN_MAX_FILE_BYTES": "2048",
        }
    )

    assert settings.allowed_roots == (allowed.resolve(),)
    assert settings.scan_max_files == 42
    assert settings.scan_max_file_bytes == 2048


@pytest.mark.parametrize(
    ("variable", "value", "message"),
    [
        ("LABPILOT_ALLOWED_ROOTS", "not-json", "must be a JSON array"),
        ("LABPILOT_ALLOWED_ROOTS", "[]", "must be a non-empty JSON array"),
        ("LABPILOT_ALLOWED_ROOTS", '["relative"]', "must be absolute paths"),
        ("LABPILOT_SCAN_MAX_FILES", "0", "must be a positive integer"),
        ("LABPILOT_SCAN_MAX_FILE_BYTES", "invalid", "must be a positive integer"),
    ],
)
def test_settings_reject_invalid_scan_configuration(
    tmp_path: Path, variable: str, value: str, message: str
) -> None:
    values = {"LABPILOT_STATE_DIR": str(tmp_path / "state"), variable: value}

    with pytest.raises(ValueError, match=message):
        Settings.from_env(values)


def test_settings_reject_nonexistent_allowed_root(tmp_path: Path) -> None:
    missing = tmp_path / "missing"

    with pytest.raises(ValueError, match="must exist"):
        Settings.from_env(
            {
                "LABPILOT_STATE_DIR": str(tmp_path / "state"),
                "LABPILOT_ALLOWED_ROOTS": '["{}"]'.format(missing),
            }
        )
