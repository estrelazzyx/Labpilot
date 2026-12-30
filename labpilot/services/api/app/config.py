import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping, Optional, Tuple

DEFAULT_ALLOWED_HOSTS = ("127.0.0.1", "localhost")


def _positive_integer(values: Mapping[str, str], name: str, default: int) -> int:
    raw_value = values.get(name, str(default))
    try:
        value = int(raw_value)
    except ValueError as error:
        raise ValueError("{} must be a positive integer".format(name)) from error
    if value <= 0:
        raise ValueError("{} must be a positive integer".format(name))
    return value


def _boolean(values: Mapping[str, str], name: str, default: bool = False) -> bool:
    raw_value = values.get(name)
    if raw_value is None:
        return default
    normalized = raw_value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ValueError("{} must be a boolean".format(name))


def _path_list(
    values: Mapping[str, str],
    name: str,
    default: Tuple[Path, ...],
    require_directory: bool,
) -> Tuple[Path, ...]:
    raw_value = values.get(name)
    if raw_value is None:
        return tuple(path.expanduser().resolve() for path in default)
    try:
        configured = json.loads(raw_value)
    except json.JSONDecodeError as error:
        raise ValueError("{} must be a JSON array".format(name)) from error
    if not isinstance(configured, list) or not configured:
        raise ValueError("{} must be a non-empty JSON array".format(name))

    paths = []
    for value in configured:
        if not isinstance(value, str) or not value:
            raise ValueError("{} entries must be paths".format(name))
        path = Path(value).expanduser()
        if not path.is_absolute():
            raise ValueError("{} entries must be absolute paths".format(name))
        try:
            resolved = path.resolve(strict=True)
        except OSError as error:
            raise ValueError("{} entries must exist".format(name)) from error
        if require_directory and not resolved.is_dir():
            raise ValueError("{} entries must be directories".format(name))
        if not require_directory and not resolved.is_file():
            raise ValueError("{} entries must be files".format(name))
        if resolved not in paths:
            paths.append(resolved)
    return tuple(paths)


def _host_list(
    values: Mapping[str, str],
    name: str,
    default: Tuple[str, ...],
) -> Tuple[str, ...]:
    raw_value = values.get(name)
    if raw_value is None:
        return default
    try:
        configured = json.loads(raw_value)
    except json.JSONDecodeError as error:
        raise ValueError("{} must be a JSON array".format(name)) from error
    if not isinstance(configured, list) or not configured:
        raise ValueError("{} must be a non-empty JSON array".format(name))
    hosts = []
    for value in configured:
        if not isinstance(value, str) or not value or "/" in value:
            raise ValueError("{} entries must be host names".format(name))
        normalized = value.strip().lower()
        if normalized not in hosts:
            hosts.append(normalized)
    return tuple(hosts)


@dataclass(frozen=True)
class Settings:
    state_dir: Path
    database_path: Path
    allowed_roots: Tuple[Path, ...]
    allowed_python_executables: Tuple[Path, ...]
    scan_max_files: int
    scan_max_file_bytes: int
    approval_ttl_seconds: int
    run_timeout_seconds: int
    max_output_bytes: int
    worker_poll_interval_ms: int
    allow_cpu_smoke: bool
    allowed_hosts: Tuple[str, ...]
    api_token: Optional[str] = None

    @classmethod
    def from_env(cls, environ: Optional[Mapping[str, str]] = None) -> "Settings":
        values = os.environ if environ is None else environ
        state_dir = Path(
            values.get("LABPILOT_STATE_DIR", "~/.local/state/labpilot")
        ).expanduser()
        if not state_dir.is_absolute():
            raise ValueError("LABPILOT_STATE_DIR must be an absolute path")
        state_dir = state_dir.resolve()
        allowed_roots = _path_list(
            values,
            "LABPILOT_ALLOWED_ROOTS",
            (Path.cwd(),),
            require_directory=True,
        )
        allowed_python_executables = _path_list(
            values,
            "LABPILOT_ALLOWED_PYTHONS",
            (Path(sys.executable),),
            require_directory=False,
        )
        return cls(
            state_dir=state_dir,
            database_path=state_dir / "labpilot.sqlite3",
            allowed_roots=allowed_roots,
            allowed_python_executables=allowed_python_executables,
            scan_max_files=_positive_integer(values, "LABPILOT_SCAN_MAX_FILES", 5000),
            scan_max_file_bytes=_positive_integer(
                values, "LABPILOT_SCAN_MAX_FILE_BYTES", 1048576
            ),
            approval_ttl_seconds=_positive_integer(
                values, "LABPILOT_APPROVAL_TTL_SECONDS", 900
            ),
            run_timeout_seconds=_positive_integer(
                values, "LABPILOT_RUN_TIMEOUT_SECONDS", 86400
            ),
            max_output_bytes=_positive_integer(
                values, "LABPILOT_MAX_OUTPUT_BYTES", 1048576
            ),
            worker_poll_interval_ms=_positive_integer(
                values, "LABPILOT_WORKER_POLL_INTERVAL_MS", 250
            ),
            allow_cpu_smoke=_boolean(values, "LABPILOT_ALLOW_CPU_SMOKE", False),
            allowed_hosts=_host_list(
                values, "LABPILOT_ALLOWED_HOSTS", DEFAULT_ALLOWED_HOSTS
            ),
            api_token=(values.get("LABPILOT_API_TOKEN") or "").strip() or None,
        )

    def create_state_dir(self) -> None:
        self.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(self.state_dir, 0o700)
        for name in ("runs", "reports", "patches"):
            directory = self.state_dir / name
            directory.mkdir(mode=0o700, exist_ok=True)
            os.chmod(directory, 0o700)
