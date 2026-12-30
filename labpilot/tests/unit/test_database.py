from pathlib import Path
import sqlite3

import pytest

from app.database import Database, SCHEMA_VERSION


def test_database_initialization_creates_complete_schema(tmp_path: Path) -> None:
    database = Database(tmp_path / "labpilot.sqlite3")

    database.initialize()
    database.check()

    with database.connect() as connection:
        version = connection.execute(
            "SELECT value FROM service_state WHERE key = 'schema_version'"
        ).fetchone()
        project_table = connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects'"
        ).fetchone()

    assert version is not None
    assert version["value"] == SCHEMA_VERSION
    assert project_table is not None


def test_database_refuses_downgrade_from_newer_schema(tmp_path: Path) -> None:
    database_path = tmp_path / "labpilot.sqlite3"
    connection = sqlite3.connect(str(database_path))
    connection.execute(
        """
        CREATE TABLE service_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    connection.execute(
        "INSERT INTO service_state (key, value) VALUES ('schema_version', '99')"
    )
    connection.commit()
    connection.close()

    with pytest.raises(RuntimeError, match="refusing to modify"):
        Database(database_path).initialize()


def test_database_upgrades_phase_one_schema_without_losing_state(tmp_path: Path) -> None:
    database_path = tmp_path / "labpilot.sqlite3"
    connection = sqlite3.connect(str(database_path))
    connection.execute(
        """
        CREATE TABLE service_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    connection.execute(
        "INSERT INTO service_state (key, value) VALUES ('schema_version', '1')"
    )
    connection.execute(
        "INSERT INTO service_state (key, value) VALUES ('preserved', 'yes')"
    )
    connection.commit()
    connection.close()

    database = Database(database_path)
    database.initialize()

    with database.connect() as upgraded:
        version = upgraded.execute(
            "SELECT value FROM service_state WHERE key = 'schema_version'"
        ).fetchone()
        preserved = upgraded.execute(
            "SELECT value FROM service_state WHERE key = 'preserved'"
        ).fetchone()

    assert version["value"] == SCHEMA_VERSION
    assert preserved["value"] == "yes"
    assert database.fetch_one("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'patch_batches'") is not None
