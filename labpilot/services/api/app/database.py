import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Sequence


SCHEMA_VERSION = "6"


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(str(self.path), timeout=10.0)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute("PRAGMA busy_timeout = 10000")
            yield connection
        finally:
            connection.close()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                yield connection
                connection.commit()
            except Exception as error:
                if getattr(error, "commit_transaction", False):
                    connection.commit()
                else:
                    connection.rollback()
                raise

    def execute(self, sql: str, parameters: Sequence[Any] = ()) -> int:
        with self.connect() as connection:
            cursor = connection.execute(sql, parameters)
            connection.commit()
            return cursor.rowcount

    def fetch_one(
        self, sql: str, parameters: Sequence[Any] = ()
    ) -> Optional[Dict[str, Any]]:
        with self.connect() as connection:
            row = connection.execute(sql, parameters).fetchone()
        return dict(row) if row is not None else None

    def fetch_all(
        self, sql: str, parameters: Sequence[Any] = ()
    ) -> List[Dict[str, Any]]:
        with self.connect() as connection:
            rows = connection.execute(sql, parameters).fetchall()
        return [dict(row) for row in rows]

    def initialize(self) -> None:
        self._check_schema_downgrade()
        with self.connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS service_state (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    path TEXT NOT NULL UNIQUE,
                    framework TEXT NOT NULL,
                    python_path TEXT,
                    git_remote TEXT,
                    current_commit TEXT,
                    profile_json TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS experiments (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id),
                    name TEXT NOT NULL,
                    objective TEXT NOT NULL,
                    config_json TEXT NOT NULL,
                    baseline_run_id TEXT,
                    status TEXT NOT NULL,
                    validation_digest TEXT,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS runs (
                    id TEXT PRIMARY KEY,
                    experiment_id TEXT NOT NULL REFERENCES experiments(id),
                    status TEXT NOT NULL,
                    command_json TEXT NOT NULL,
                    working_directory TEXT NOT NULL,
                    python_path TEXT NOT NULL,
                    train_entry TEXT NOT NULL,
                    gpu_id INTEGER NOT NULL,
                    seed INTEGER NOT NULL,
                    env_json TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    approval_id TEXT,
                    worker_pid INTEGER,
                    pid INTEGER,
                    start_time TEXT,
                    end_time TEXT,
                    exit_code INTEGER,
                    error_type TEXT,
                    error_message TEXT,
                    stdout_path TEXT NOT NULL,
                    stderr_path TEXT NOT NULL,
                    checkpoint_path TEXT,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS metrics (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
                    epoch INTEGER,
                    step INTEGER,
                    train_loss REAL,
                    val_loss REAL,
                    accuracy REAL,
                    precision REAL,
                    recall REAL,
                    f1 REAL,
                    learning_rate REAL,
                    gpu_memory_mb INTEGER,
                    gpu_utilization_percent INTEGER,
                    raw_line_number INTEGER,
                    recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS artifacts (
                    id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
                    type TEXT NOT NULL,
                    path TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS approvals (
                    id TEXT PRIMARY KEY,
                    action TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    digest TEXT NOT NULL,
                    status TEXT NOT NULL,
                    requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    decided_at TEXT,
                    expires_at TEXT NOT NULL,
                    reason TEXT,
                    consumed_at TEXT
                );

                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
                    event_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS patches (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id),
                    relative_path TEXT NOT NULL,
                    original_sha256 TEXT NOT NULL,
                    proposed_sha256 TEXT NOT NULL,
                    original_content TEXT NOT NULL,
                    proposed_content TEXT NOT NULL,
                    diff_text TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    status TEXT NOT NULL,
                    validation_json TEXT,
                    test_json TEXT,
                    smoke_json TEXT,
                    backup_path TEXT,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS patch_batches (
                    id TEXT PRIMARY KEY,
                    scope TEXT NOT NULL,
                    project_id TEXT NOT NULL REFERENCES projects(id),
                    parent_id TEXT REFERENCES patch_batches(id),
                    version INTEGER NOT NULL,
                    superseded_by TEXT,
                    status TEXT NOT NULL,
                    data TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_runs_experiment ON runs(experiment_id);
                CREATE INDEX IF NOT EXISTS idx_metrics_run ON metrics(run_id, id);
                CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, id);
                CREATE INDEX IF NOT EXISTS idx_approvals_target ON approvals(target_id, action);
                """
            )
            self._ensure_project_columns(connection)
            self._ensure_metric_columns(connection)
            self._ensure_patch_columns(connection)
            connection.execute(
                """
                INSERT INTO service_state (key, value, updated_at)
                VALUES ('schema_version', ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (SCHEMA_VERSION,),
            )
            connection.commit()

    def _check_schema_downgrade(self) -> None:
        try:
            row = self.fetch_one(
                "SELECT value FROM service_state WHERE key = 'schema_version'"
            )
        except sqlite3.OperationalError:
            return
        if row is None:
            return
        try:
            stored = int(str(row["value"]))
        except ValueError:
            return
        if stored > int(SCHEMA_VERSION):
            raise RuntimeError(
                "The LabPilot database schema version {} is newer than this "
                "application's schema version {}. Upgrade the application or "
                "move the state directory; refusing to modify the database.".format(
                    stored, SCHEMA_VERSION
                )
            )

    @staticmethod
    def _ensure_project_columns(connection: sqlite3.Connection) -> None:
        rows = connection.execute("PRAGMA table_info(projects)").fetchall()
        columns = {row["name"] for row in rows}
        for name in ("python_path", "git_remote", "current_commit"):
            if name not in columns:
                connection.execute("ALTER TABLE projects ADD COLUMN {} TEXT".format(name))

    @staticmethod
    def _ensure_metric_columns(connection: sqlite3.Connection) -> None:
        rows = connection.execute("PRAGMA table_info(metrics)").fetchall()
        columns = {row["name"] for row in rows}
        if "gpu_utilization_percent" not in columns:
            connection.execute(
                "ALTER TABLE metrics ADD COLUMN gpu_utilization_percent INTEGER"
            )

    @staticmethod
    def _ensure_patch_columns(connection: sqlite3.Connection) -> None:
        rows = connection.execute("PRAGMA table_info(patches)").fetchall()
        columns = {row["name"] for row in rows}
        if "smoke_json" not in columns:
            connection.execute("ALTER TABLE patches ADD COLUMN smoke_json TEXT")

    def check(self) -> None:
        with self.connect() as connection:
            row = connection.execute("SELECT 1").fetchone()
        if row is None or row[0] != 1:
            raise RuntimeError("SQLite health check failed")

    def save_project(self, profile: Dict[str, object]) -> None:
        encoded_profile = json.dumps(
            profile, ensure_ascii=True, sort_keys=True, separators=(",", ":")
        )
        with self.connect() as connection:
            connection.execute(
                """
                INSERT INTO projects (
                    id, name, path, framework, git_remote, current_commit, profile_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    path = excluded.path,
                    framework = excluded.framework,
                    git_remote = excluded.git_remote,
                    current_commit = excluded.current_commit,
                    profile_json = excluded.profile_json,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (
                    profile["project_id"],
                    profile["name"],
                    profile["path"],
                    profile["framework"],
                    profile.get("git_remote"),
                    profile.get("current_commit"),
                    encoded_profile,
                ),
            )
            connection.commit()

    def get_project(self, project_id: str) -> Optional[Dict[str, object]]:
        with self.connect() as connection:
            row = connection.execute(
                "SELECT profile_json FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
        if row is None:
            return None
        profile = json.loads(row["profile_json"])
        if not isinstance(profile, dict):
            raise RuntimeError("Stored project profile is invalid")
        return profile
