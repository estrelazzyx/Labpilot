import ast
import difflib
import hashlib
import json
import os
import stat
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

try:
    import tomllib
except ModuleNotFoundError:  # pragma: no cover - exercised on Python 3.9
    import tomli as tomllib

from .config import Settings
from .database import Database
from .errors import ApiError
from .experiments import (
    canonical_json,
    config_digest,
    consume_approval,
    new_id,
    request_approval,
    resolve_project,
    validate_args,
    validate_env,
    validate_python,
)


PATCH_PROPOSED = "PROPOSED"
PATCH_VALIDATED = "VALIDATED"
PATCH_VALIDATION_FAILED = "VALIDATION_FAILED"
PATCH_TESTED = "TESTED"
PATCH_TEST_FAILED = "TEST_FAILED"
PATCH_SMOKE_PASSED = "SMOKE_PASSED"
PATCH_SMOKE_FAILED = "SMOKE_FAILED"
PATCH_PENDING_APPLY = "PENDING_APPLY_APPROVAL"
PATCH_APPLIED = "APPLIED"
PATCH_PENDING_ROLLBACK = "PENDING_ROLLBACK_APPROVAL"
PATCH_ROLLED_BACK = "ROLLED_BACK"

APPLY_READY_STATUSES = {PATCH_SMOKE_PASSED}
TESTABLE_STATUSES = {PATCH_VALIDATED, PATCH_TESTED, PATCH_TEST_FAILED}
SMOKEABLE_STATUSES = {PATCH_TESTED, PATCH_SMOKE_PASSED, PATCH_SMOKE_FAILED}
MIRROR_SKIPPED_DIRECTORIES = {
    ".git",
    ".hg",
    ".mypy_cache",
    ".pytest_cache",
    ".svn",
    ".tox",
    ".venv",
    "__pycache__",
    "node_modules",
    "venv",
}
TEST_ENV_KEYS = {
    "COMSPEC",
    "HOME",
    "HOMEDRIVE",
    "HOMEPATH",
    "LANG",
    "LC_ALL",
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
    "WINDIR",
}


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _invalid_status(patch_id: str, status: object, expected: Sequence[str]) -> ApiError:
    return ApiError(
        "PATCH_STATUS_INVALID",
        "The patch is not in a valid state for this operation.",
        409,
        {"patch_id": patch_id, "status": status, "expected": list(expected)},
    )


def _normalize_relative_path(value: str) -> Tuple[Path, str]:
    if not value or "\x00" in value:
        raise ApiError("PATCH_PATH_INVALID", "relative_path is invalid.", 422)
    relative = Path(value)
    if relative.is_absolute() or not relative.parts or relative == Path("."):
        raise ApiError(
            "PATCH_PATH_INVALID",
            "relative_path must identify one project-relative file.",
            422,
            {"relative_path": value},
        )
    if any(part in {"", ".", ".."} for part in relative.parts):
        raise ApiError(
            "PATCH_PATH_INVALID",
            "relative_path cannot traverse outside the project.",
            422,
            {"relative_path": value},
        )
    return relative, relative.as_posix()


def _ordinary_path(root: Path, relative: Path) -> Path:
    current = root
    for part in relative.parts:
        current = current / part
        try:
            metadata = os.lstat(str(current))
        except FileNotFoundError as error:
            raise ApiError(
                "PATCH_FILE_NOT_FOUND",
                "The target file was not found.",
                404,
                {"relative_path": relative.as_posix()},
            ) from error
        except OSError as error:
            raise ApiError(
                "PATCH_FILE_UNREADABLE",
                "The target path could not be inspected.",
                422,
                {"relative_path": relative.as_posix()},
            ) from error
        if stat.S_ISLNK(metadata.st_mode):
            raise ApiError(
                "PATCH_SYMLINK_NOT_ALLOWED",
                "Patch paths cannot contain symbolic links.",
                422,
                {"relative_path": relative.as_posix()},
            )

    target = root / relative
    try:
        resolved = target.resolve(strict=True)
        metadata = os.lstat(str(target))
    except OSError as error:
        raise ApiError(
            "PATCH_FILE_NOT_FOUND",
            "The target file was not found.",
            404,
            {"relative_path": relative.as_posix()},
        ) from error
    if not _is_relative_to(resolved, root):
        raise ApiError(
            "PATCH_PATH_NOT_ALLOWED",
            "The target file is outside the project.",
            403,
            {"relative_path": relative.as_posix()},
        )
    if not stat.S_ISREG(metadata.st_mode):
        raise ApiError(
            "PATCH_FILE_INVALID",
            "The patch target must be one regular text file.",
            422,
            {"relative_path": relative.as_posix()},
        )
    return target


def _project_root(
    database: Database, settings: Settings, project_id: str
) -> Tuple[Dict[str, object], Path]:
    project = resolve_project(database, settings, project_id)
    try:
        root = Path(str(project["path"])).resolve(strict=True)
    except OSError as error:
        raise ApiError(
            "PROJECT_PATH_NOT_FOUND",
            "The stored project path no longer exists.",
            404,
            {"project_id": project_id},
        ) from error
    if not root.is_dir():
        raise ApiError(
            "PROJECT_PATH_INVALID",
            "The stored project path is not a directory.",
            422,
            {"project_id": project_id},
        )
    return project, root


def _read_bytes(path: Path, max_bytes: int) -> Tuple[bytes, int]:
    try:
        before = os.lstat(str(path))
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(str(path), flags)
    except OSError as error:
        raise ApiError(
            "PATCH_FILE_UNREADABLE",
            "The target file could not be read safely.",
            422,
            {"path": str(path)},
        ) from error
    try:
        opened = os.fstat(descriptor)
        if (
            not stat.S_ISREG(opened.st_mode)
            or before.st_dev != opened.st_dev
            or before.st_ino != opened.st_ino
        ):
            raise ApiError(
                "PATCH_FILE_CHANGED",
                "The target file changed while it was being opened.",
                409,
                {"path": str(path)},
            )
        if opened.st_size > max_bytes:
            raise ApiError(
                "PATCH_FILE_TOO_LARGE",
                "The target file exceeds the configured size limit.",
                422,
                {"path": str(path), "max_bytes": max_bytes},
            )
        chunks: List[bytes] = []
        size = 0
        while True:
            chunk = os.read(descriptor, min(1024 * 1024, max_bytes + 1 - size))
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
            if size > max_bytes:
                raise ApiError(
                    "PATCH_FILE_TOO_LARGE",
                    "The target file exceeds the configured size limit.",
                    422,
                    {"path": str(path), "max_bytes": max_bytes},
                )
        return b"".join(chunks), stat.S_IMODE(opened.st_mode)
    finally:
        os.close(descriptor)


def _read_text(path: Path, max_bytes: int) -> Tuple[str, bytes, int]:
    raw, mode = _read_bytes(path, max_bytes)
    try:
        content = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ApiError(
            "PATCH_FILE_NOT_TEXT",
            "The patch target must be UTF-8 text.",
            422,
            {"path": str(path)},
        ) from error
    if "\x00" in content:
        raise ApiError(
            "PATCH_FILE_NOT_TEXT",
            "The patch target must not contain NUL bytes.",
            422,
            {"path": str(path)},
        )
    return content, raw, mode


def _target_for_patch(
    database: Database, settings: Settings, patch: Dict[str, object]
) -> Tuple[Path, Path]:
    _, root = _project_root(database, settings, str(patch["project_id"]))
    relative, normalized = _normalize_relative_path(str(patch["relative_path"]))
    if normalized != patch["relative_path"]:
        raise ApiError(
            "PATCH_RECORD_INVALID", "The stored patch path is not canonical.", 500
        )
    return root, _ordinary_path(root, relative)


def _decode_patch(row: Dict[str, object]) -> Dict[str, object]:
    patch = dict(row)
    for stored, decoded in (
        ("validation_json", "validation"),
        ("test_json", "test"),
        ("smoke_json", "smoke"),
    ):
        value = patch.pop(stored)
        patch[decoded] = json.loads(str(value)) if value is not None else None
    return patch


def get_patch(database: Database, patch_id: str) -> Dict[str, object]:
    row = database.fetch_one("SELECT * FROM patches WHERE id = ?", (patch_id,))
    if row is None:
        raise ApiError(
            "PATCH_NOT_FOUND",
            "The requested patch was not found.",
            404,
            {"patch_id": patch_id},
        )
    return _decode_patch(row)


def analyze_code(
    database: Database,
    settings: Settings,
    project_id: str,
    relative_path: str,
) -> Dict[str, object]:
    _, root = _project_root(database, settings, project_id)
    relative, normalized = _normalize_relative_path(relative_path)
    if relative.suffix.lower() != ".py":
        raise ApiError(
            "ANALYSIS_FILE_INVALID",
            "Code analysis only accepts a project-relative Python file.",
            422,
            {"relative_path": relative_path},
        )
    target = _ordinary_path(root, relative)
    content, raw, _ = _read_text(target, settings.scan_max_file_bytes)
    imports: List[str] = []
    functions: List[str] = []
    classes: List[str] = []
    syntax_ok = True
    try:
        tree = ast.parse(content, filename=normalized)
    except SyntaxError:
        syntax_ok = False
    else:
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imports.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                module = node.module or ""
                imports.append("{}{}".format("." * node.level, module))
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                functions.append(node.name)
            elif isinstance(node, ast.ClassDef):
                classes.append(node.name)
    return {
        "path": normalized,
        "sha256": _sha256(raw),
        "bytes": len(raw),
        "line_count": len(content.splitlines()),
        "syntax_ok": syntax_ok,
        "imports": sorted(set(imports)),
        "functions": sorted(set(functions)),
        "classes": sorted(set(classes)),
    }


def read_patch_source(
    database: Database, settings: Settings, project_id: str, relative_path: str
) -> Dict[str, object]:
    _, root = _project_root(database, settings, project_id)
    relative, normalized = _normalize_relative_path(relative_path)
    if relative.suffix.lower() not in {".py", ".json", ".toml"} or any(
        part.startswith(".") for part in relative.parts
    ):
        raise ApiError("TEAM_PATCH_PATH_INVALID", "Select an ordinary Python, JSON or TOML file.", 422)
    target = _ordinary_path(root, relative)
    content, raw, _ = _read_text(target, min(12288, settings.scan_max_file_bytes))
    return {"path": normalized, "content": content, "sha256": _sha256(raw)}


def propose_patch(
    database: Database,
    settings: Settings,
    project_id: str,
    relative_path: str,
    proposed_content: str,
    reason: str,
    expected_sha256: Optional[str] = None,
) -> Dict[str, object]:
    if not isinstance(proposed_content, str) or "\x00" in proposed_content:
        raise ApiError(
            "PATCH_CONTENT_INVALID", "proposed_content must be UTF-8 text.", 422
        )
    proposed_raw = proposed_content.encode("utf-8")
    if len(proposed_raw) > settings.scan_max_file_bytes:
        raise ApiError(
            "PATCH_FILE_TOO_LARGE",
            "The proposed file exceeds the configured size limit.",
            422,
            {"max_bytes": settings.scan_max_file_bytes},
        )
    _, root = _project_root(database, settings, project_id)
    relative, normalized = _normalize_relative_path(relative_path)
    target = _ordinary_path(root, relative)
    original_content, original_raw, _ = _read_text(
        target, settings.scan_max_file_bytes
    )
    if expected_sha256 is not None and _sha256(original_raw) != expected_sha256:
        raise ApiError("PATCH_SOURCE_CHANGED", "The selected source changed while drafting the patch.", 409)
    if original_raw == proposed_raw:
        raise ApiError(
            "PATCH_NO_CHANGES", "The proposed content does not change the file.", 422
        )

    diff_text = "".join(
        difflib.unified_diff(
            original_content.splitlines(keepends=True),
            proposed_content.splitlines(keepends=True),
            fromfile="a/{}".format(normalized),
            tofile="b/{}".format(normalized),
        )
    )
    patch_id = new_id("patch")
    database.execute(
        """
        INSERT INTO patches (
            id, project_id, relative_path, original_sha256, proposed_sha256,
            original_content, proposed_content, diff_text, reason, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            patch_id,
            project_id,
            normalized,
            _sha256(original_raw),
            _sha256(proposed_raw),
            original_content,
            proposed_content,
            diff_text,
            reason,
            PATCH_PROPOSED,
        ),
    )
    return get_patch(database, patch_id)


def preview_patch(database: Database, patch_id: str) -> Dict[str, object]:
    patch = get_patch(database, patch_id)
    return {
        "patch_id": patch["id"],
        "project_id": patch["project_id"],
        "relative_path": patch["relative_path"],
        "original_sha256": patch["original_sha256"],
        "proposed_sha256": patch["proposed_sha256"],
        "diff_text": patch["diff_text"],
        "reason": patch["reason"],
        "status": patch["status"],
    }


def _validation_error(error: Exception) -> Dict[str, object]:
    result: Dict[str, object] = {
        "type": type(error).__name__,
        "message": str(error),
    }
    line = getattr(error, "lineno", None)
    column = getattr(error, "offset", None)
    if line is not None:
        result["line"] = line
    if column is not None:
        result["column"] = column
    return result


def _syntax_validation(path: str, content: str, syntax_check: bool) -> Dict[str, object]:
    suffix = Path(path).suffix.lower()
    validator = "utf-8 text"
    error_details: List[Dict[str, object]] = []
    try:
        if syntax_check and suffix == ".py":
            validator = "ast.parse"
            ast.parse(content, filename=path)
        elif syntax_check and suffix == ".json":
            validator = "json"
            json.loads(content)
        elif syntax_check and suffix == ".toml":
            validator = "toml"
            tomllib.loads(content)
    except (SyntaxError, json.JSONDecodeError, tomllib.TOMLDecodeError) as error:
        error_details.append(_validation_error(error))
    return {"valid": not error_details, "validator": validator,
            "syntax_check_requested": syntax_check, "errors": error_details}


def validate_patch(
    database: Database, patch_id: str, syntax_check: bool = True
) -> Dict[str, object]:
    patch = get_patch(database, patch_id)
    if patch["status"] in {
        PATCH_SMOKE_PASSED,
        PATCH_SMOKE_FAILED,
        PATCH_PENDING_APPLY,
        PATCH_APPLIED,
        PATCH_PENDING_ROLLBACK,
        PATCH_ROLLED_BACK,
    }:
        raise _invalid_status(
            patch_id,
            patch["status"],
            [PATCH_PROPOSED, PATCH_VALIDATED, PATCH_VALIDATION_FAILED],
        )

    validation = _syntax_validation(str(patch["relative_path"]), str(patch["proposed_content"]), syntax_check)
    status = PATCH_VALIDATED if validation["valid"] else PATCH_VALIDATION_FAILED
    database.execute(
        """
        UPDATE patches SET status = ?, validation_json = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        """,
        (status, canonical_json(validation), patch_id),
    )
    return {
        "patch_id": patch_id,
        "status": status,
        "validation": validation,
    }


def _validate_pytest_command(
    settings: Settings, root: Path, command_args: Sequence[str]
) -> List[str]:
    command = list(command_args)
    if len(command) < 4 or len(command) > 64:
        raise ApiError(
            "PATCH_TEST_COMMAND_INVALID",
            "The test command must name Python, -m pytest, and a test module.",
            422,
        )
    if any(
        not isinstance(value, str) or not value or "\x00" in value
        for value in command
    ):
        raise ApiError(
            "PATCH_TEST_COMMAND_INVALID",
            "The test command contains invalid arguments.",
            422,
        )
    validate_python(command[0], settings)
    requested_interpreter = Path(command[0]).expanduser()
    if not requested_interpreter.is_absolute():
        requested_interpreter = Path.cwd() / requested_interpreter
    if command[1:3] != ["-m", "pytest"]:
        raise ApiError(
            "PATCH_TEST_COMMAND_NOT_ALLOWED",
            "Only an allowed Python executable running -m pytest is permitted.",
            403,
        )
    for node in command[3:]:
        if node.startswith("-"):
            raise ApiError(
                "PATCH_TEST_COMMAND_NOT_ALLOWED",
                "Pytest options are not permitted; name explicit test modules only.",
                403,
                {"argument": node},
            )
        module_path = node.split("::", 1)[0]
        relative, _ = _normalize_relative_path(module_path)
        if relative.suffix.lower() != ".py":
            raise ApiError(
                "PATCH_TEST_MODULE_INVALID",
                "Every pytest target must be a project-relative Python module.",
                422,
                {"module": module_path},
            )
        _ordinary_path(root, relative)
    command[0] = str(requested_interpreter)
    return command


def _copy_regular_file(source: Path, destination: Path, max_bytes: int) -> None:
    raw, mode = _read_bytes(source, max_bytes)
    descriptor = os.open(
        str(destination), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode or 0o600
    )
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(raw)
    except Exception:
        try:
            os.close(descriptor)
        except OSError:
            pass
        raise
    os.chmod(str(destination), mode or 0o600)


def _private_patch_directory(settings: Settings, patch_id: str) -> Path:
    state_dir = settings.state_dir.resolve()
    patches_directory = state_dir / "patches"
    for directory in (state_dir, patches_directory):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        metadata = os.lstat(str(directory))
        if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
            raise ApiError(
                "PATCH_STATE_INVALID",
                "The patch state path must contain only ordinary directories.",
                500,
            )
        os.chmod(str(directory), 0o700)
    directory = patches_directory / patch_id
    directory.mkdir(mode=0o700, exist_ok=True)
    metadata = os.lstat(str(directory))
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
        raise ApiError(
            "PATCH_STATE_INVALID",
            "The patch state path must contain only ordinary directories.",
            500,
        )
    os.chmod(str(directory), 0o700)
    return directory


def _mirror_project(root: Path, destination: Path, settings: Settings) -> None:
    destination.mkdir(mode=0o700)
    state_dir = settings.state_dir.resolve()
    stack: List[Tuple[Path, Path]] = [(root, destination)]
    copied_files = 0
    while stack:
        source_directory, destination_directory = stack.pop()
        try:
            metadata = os.lstat(str(source_directory))
            resolved_directory = source_directory.resolve(strict=True)
        except OSError as error:
            raise ApiError(
                "PATCH_TEST_MIRROR_FAILED",
                "The project changed while it was copied for isolated testing.",
                409,
                {"path": str(source_directory)},
            ) from error
        if (
            stat.S_ISLNK(metadata.st_mode)
            or not stat.S_ISDIR(metadata.st_mode)
            or not _is_relative_to(resolved_directory, root)
        ):
            raise ApiError(
                "PATCH_TEST_MIRROR_FAILED",
                "The project changed while it was copied for isolated testing.",
                409,
                {"path": str(source_directory)},
            )
        try:
            entries = sorted(
                os.scandir(str(source_directory)), key=lambda entry: entry.name
            )
        except OSError as error:
            raise ApiError(
                "PATCH_TEST_MIRROR_FAILED",
                "The project could not be copied for isolated testing.",
                422,
                {"path": str(source_directory)},
            ) from error
        for entry in entries:
            source = Path(entry.path)
            if entry.is_symlink():
                continue
            try:
                resolved = source.resolve(strict=True)
            except OSError:
                continue
            if resolved == state_dir or _is_relative_to(resolved, state_dir):
                continue
            target = destination_directory / entry.name
            if entry.is_dir(follow_symlinks=False):
                if entry.name in MIRROR_SKIPPED_DIRECTORIES:
                    continue
                target.mkdir(mode=0o700)
                stack.append((source, target))
            elif entry.is_file(follow_symlinks=False):
                copied_files += 1
                if copied_files > settings.scan_max_files:
                    raise ApiError(
                        "PATCH_TEST_MIRROR_LIMIT",
                        "The project exceeds the configured mirror file limit.",
                        422,
                        {"max_files": settings.scan_max_files},
                    )
                _copy_regular_file(source, target, settings.scan_max_file_bytes)


def _bounded_output(value: object, limit: int) -> Tuple[str, bool]:
    if value is None:
        raw = b""
    elif isinstance(value, bytes):
        raw = value
    else:
        raw = str(value).encode("utf-8", errors="replace")
    truncated = len(raw) > limit
    return raw[:limit].decode("utf-8", errors="replace"), truncated


def _isolated_environment(extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    environment = {
        key: value for key, value in os.environ.items() if key in TEST_ENV_KEYS
    }
    environment.update(
        {
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONNOUSERSITE": "1",
            "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1",
            "PYTEST_ADDOPTS": "-p no:cacheprovider",
        }
    )
    if extra is not None:
        environment.update(extra)
    return environment


def _run_bounded(
    command: Sequence[str],
    cwd: Path,
    environment: Dict[str, str],
    timeout_seconds: int,
    output_limit: int,
) -> Dict[str, object]:
    timed_out = False
    returncode: Optional[int]
    with tempfile.TemporaryFile() as stdout_file, tempfile.TemporaryFile() as stderr_file:
        try:
            completed = subprocess.run(
                list(command),
                cwd=str(cwd),
                env=environment,
                shell=False,
                stdin=subprocess.DEVNULL,
                stdout=stdout_file,
                stderr=stderr_file,
                timeout=timeout_seconds,
                check=False,
            )
            returncode = completed.returncode
        except subprocess.TimeoutExpired:
            timed_out = True
            returncode = None
        stdout_file.seek(0)
        stderr_file.seek(0)
        stdout_value = stdout_file.read(output_limit + 1)
        stderr_value = stderr_file.read(output_limit + 1)
    stdout, stdout_truncated = _bounded_output(stdout_value, output_limit)
    stderr, stderr_truncated = _bounded_output(stderr_value, output_limit)
    return {
        "passed": not timed_out and returncode == 0,
        "timed_out": timed_out,
        "returncode": returncode,
        "command": list(command),
        "cwd": str(cwd),
        "stdout": stdout,
        "stderr": stderr,
        "stdout_truncated": stdout_truncated,
        "stderr_truncated": stderr_truncated,
    }


def _stage_replacement(path: Path, content: bytes, mode: int) -> Path:
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=".labpilot-patch-", dir=str(path.parent)
    )
    temporary = Path(temporary_name)
    try:
        os.chmod(temporary_name, mode)
        with os.fdopen(descriptor, "wb") as stream:
            descriptor = None
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
    except Exception:
        if descriptor is not None:
            os.close(descriptor)
        temporary.unlink(missing_ok=True)
        raise
    return temporary


def _install_replacement(path: Path, temporary: Path) -> None:
    os.replace(str(temporary), str(path))
    if hasattr(os, "O_DIRECTORY"):
        directory = os.open(str(path.parent), os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        except OSError:
            pass
        finally:
            os.close(directory)


def _atomic_replace(path: Path, content: bytes, mode: int) -> None:
    temporary = _stage_replacement(path, content, mode)
    try:
        _install_replacement(path, temporary)
    finally:
        temporary.unlink(missing_ok=True)


def test_patch(
    database: Database,
    settings: Settings,
    patch_id: str,
    command_args: Sequence[str],
    timeout_seconds: Optional[int] = None,
) -> Dict[str, object]:
    patch = get_patch(database, patch_id)
    if patch["status"] not in TESTABLE_STATUSES:
        raise _invalid_status(patch_id, patch["status"], sorted(TESTABLE_STATUSES))
    validation = patch["validation"]
    if not isinstance(validation, dict) or not validation.get("valid"):
        raise ApiError(
            "PATCH_NOT_VALIDATED",
            "The patch must pass validation before tests can run.",
            409,
            {"patch_id": patch_id},
        )

    root, target = _target_for_patch(database, settings, patch)
    current_raw, _ = _read_bytes(target, settings.scan_max_file_bytes)
    if _sha256(current_raw) != patch["original_sha256"]:
        raise ApiError(
            "PATCH_SOURCE_CHANGED",
            "The target file changed after the patch was proposed.",
            409,
            {"patch_id": patch_id},
        )
    command = _validate_pytest_command(settings, root, command_args)

    mirror_parent = _private_patch_directory(settings, patch_id)
    mirror = mirror_parent / "test-{}".format(uuid.uuid4().hex)
    _mirror_project(root, mirror, settings)
    relative, _ = _normalize_relative_path(str(patch["relative_path"]))
    mirror_target = _ordinary_path(mirror, relative)
    _, mode = _read_bytes(mirror_target, settings.scan_max_file_bytes)
    _atomic_replace(
        mirror_target, str(patch["proposed_content"]).encode("utf-8"), mode
    )

    result = _run_bounded(
        command,
        mirror,
        _isolated_environment(),
        min(settings.run_timeout_seconds, timeout_seconds or settings.run_timeout_seconds),
        settings.max_output_bytes,
    )
    status = PATCH_TESTED if result["passed"] else PATCH_TEST_FAILED
    database.execute(
        """
        UPDATE patches SET status = ?, test_json = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        """,
        (status, canonical_json(result), patch_id),
    )
    return {"patch_id": patch_id, "status": status, "test": result}


def smoke_patch(
    database: Database,
    settings: Settings,
    patch_id: str,
    python_path: str,
    train_entry: str,
    command_args: Sequence[str],
    environment: Dict[str, str],
    timeout_seconds: Optional[int] = None,
) -> Dict[str, object]:
    patch = get_patch(database, patch_id)
    if patch["status"] not in SMOKEABLE_STATUSES:
        raise _invalid_status(
            patch_id, patch["status"], sorted(SMOKEABLE_STATUSES)
        )
    test_result = patch["test"]
    if not isinstance(test_result, dict) or not test_result.get("passed"):
        raise ApiError(
            "PATCH_TEST_NOT_PASSED",
            "The patch must pass its targeted tests before smoke testing.",
            409,
            {"patch_id": patch_id},
        )

    root, target = _target_for_patch(database, settings, patch)
    current_raw, _ = _read_bytes(target, settings.scan_max_file_bytes)
    if _sha256(current_raw) != patch["original_sha256"]:
        raise ApiError(
            "PATCH_SOURCE_CHANGED",
            "The target file changed after the patch was proposed.",
            409,
            {"patch_id": patch_id},
        )
    validate_python(python_path, settings)
    requested_interpreter = Path(python_path).expanduser()
    if not requested_interpreter.is_absolute():
        requested_interpreter = Path.cwd() / requested_interpreter
    entry_relative, normalized_entry = _normalize_relative_path(train_entry)
    if entry_relative.suffix.lower() != ".py":
        raise ApiError(
            "PATCH_SMOKE_ENTRY_INVALID",
            "The smoke entry must be a project-relative Python file.",
            422,
            {"train_entry": train_entry},
        )
    _ordinary_path(root, entry_relative)
    args = validate_args(command_args)
    if any(value in {"-c", "-m"} for value in args):
        raise ApiError(
            "PATCH_SMOKE_ARGUMENT_NOT_ALLOWED",
            "Smoke arguments cannot select another Python execution mode.",
            403,
        )
    validated_environment = validate_env(environment)

    mirror_parent = _private_patch_directory(settings, patch_id)
    mirror = mirror_parent / "smoke-{}".format(uuid.uuid4().hex)
    _mirror_project(root, mirror, settings)
    patch_relative, _ = _normalize_relative_path(str(patch["relative_path"]))
    mirror_target = _ordinary_path(mirror, patch_relative)
    _, mode = _read_bytes(mirror_target, settings.scan_max_file_bytes)
    _atomic_replace(
        mirror_target, str(patch["proposed_content"]).encode("utf-8"), mode
    )
    mirror_entry = _ordinary_path(mirror, entry_relative)
    command = [str(requested_interpreter), normalized_entry] + args
    result = _run_bounded(
        command,
        mirror,
        _isolated_environment(validated_environment),
        min(settings.run_timeout_seconds, timeout_seconds or settings.run_timeout_seconds),
        settings.max_output_bytes,
    )
    result["train_entry"] = normalized_entry
    result["environment_keys"] = sorted(validated_environment)
    result["entry_sha256"] = _sha256(
        _read_bytes(mirror_entry, settings.scan_max_file_bytes)[0]
    )
    status = PATCH_SMOKE_PASSED if result["passed"] else PATCH_SMOKE_FAILED
    database.execute(
        """
        UPDATE patches SET status = ?, smoke_json = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
        """,
        (status, canonical_json(result), patch_id),
    )
    return {"patch_id": patch_id, "status": status, "smoke": result}


def _action_summary(patch: Dict[str, object], action: str) -> Dict[str, object]:
    if action == "apply_patch":
        before = patch["original_sha256"]
        after = patch["proposed_sha256"]
    else:
        before = patch["proposed_sha256"]
        after = patch["original_sha256"]
    return {
        "action": action,
        "patch_id": patch["id"],
        "project_id": patch["project_id"],
        "relative_path": patch["relative_path"],
        "before_sha256": before,
        "after_sha256": after,
        "diff_sha256": _sha256(str(patch["diff_text"]).encode("utf-8")),
        "smoke_digest": config_digest(patch["smoke"]),
        "reason": patch["reason"],
    }


def _request_action_approval(
    database: Database,
    settings: Settings,
    patch: Dict[str, object],
    action: str,
    pending_status: str,
) -> Dict[str, object]:
    summary = _action_summary(patch, action)
    digest = config_digest(summary)
    approval = request_approval(
        database, settings, action, str(patch["id"]), digest
    )
    changed = database.execute(
        """
        UPDATE patches SET status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = ?
        """,
        (pending_status, patch["id"], patch["status"]),
    )
    if changed != 1:
        raise ApiError(
            "PATCH_STATE_CONFLICT",
            "The patch changed while approval was requested.",
            409,
            {"patch_id": patch["id"]},
        )
    result = get_patch(database, str(patch["id"]))
    result["approval"] = approval
    result["approval_summary"] = summary
    result["approval_digest"] = digest
    return result


def _write_private_backup(settings: Settings, patch_id: str, content: bytes) -> Path:
    directory = _private_patch_directory(settings, patch_id)
    backup = directory / "backup-{}.bin".format(uuid.uuid4().hex)
    descriptor = os.open(
        str(backup), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600
    )
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())
    os.chmod(str(backup), 0o600)
    return backup


def _read_backup(
    settings: Settings, patch_id: str, backup_value: object, max_bytes: int
) -> bytes:
    if backup_value is None:
        raise ApiError(
            "PATCH_BACKUP_MISSING", "The applied patch has no recorded backup.", 409
        )
    expected_directory = _private_patch_directory(settings, patch_id).resolve()
    backup = Path(str(backup_value))
    if not backup.is_absolute():
        raise ApiError(
            "PATCH_BACKUP_INVALID", "The recorded backup path is invalid.", 500
        )
    try:
        metadata = os.lstat(str(backup))
        resolved = backup.resolve(strict=True)
    except OSError as error:
        raise ApiError(
            "PATCH_BACKUP_MISSING", "The recorded patch backup was not found.", 409
        ) from error
    if (
        stat.S_ISLNK(metadata.st_mode)
        or not stat.S_ISREG(metadata.st_mode)
        or resolved.parent != expected_directory
        or not resolved.name.startswith("backup-")
        or resolved.suffix != ".bin"
    ):
        raise ApiError(
            "PATCH_BACKUP_INVALID", "The recorded patch backup is not trusted.", 500
        )
    content, _ = _read_bytes(resolved, max_bytes)
    return content


def apply_patch(
    database: Database,
    settings: Settings,
    patch_id: str,
    approval_id: Optional[str] = None,
) -> Dict[str, object]:
    patch = get_patch(database, patch_id)
    if approval_id is None:
        if patch["status"] not in APPLY_READY_STATUSES:
            raise _invalid_status(
                patch_id, patch["status"], sorted(APPLY_READY_STATUSES)
            )
        _, target = _target_for_patch(database, settings, patch)
        current, _ = _read_bytes(target, settings.scan_max_file_bytes)
        if _sha256(current) != patch["original_sha256"]:
            raise ApiError(
                "PATCH_SOURCE_CHANGED",
                "The target file changed after the patch was proposed.",
                409,
                {"patch_id": patch_id},
            )
        return _request_action_approval(
            database, settings, patch, "apply_patch", PATCH_PENDING_APPLY
        )

    backup: Optional[Path] = None
    target: Optional[Path] = None
    original_mode: Optional[int] = None
    replaced = False
    try:
        with database.transaction() as connection:
            row = connection.execute(
                "SELECT * FROM patches WHERE id = ?", (patch_id,)
            ).fetchone()
            if row is None:
                raise ApiError(
                    "PATCH_NOT_FOUND", "The requested patch was not found.", 404
                )
            stored = _decode_patch(dict(row))
            if stored["status"] != PATCH_PENDING_APPLY:
                raise _invalid_status(
                    patch_id, stored["status"], [PATCH_PENDING_APPLY]
                )
            _, target = _target_for_patch(database, settings, stored)
            current, original_mode = _read_bytes(
                target, settings.scan_max_file_bytes
            )
            if _sha256(current) != stored["original_sha256"]:
                raise ApiError(
                    "PATCH_SOURCE_CHANGED",
                    "The target file changed after the patch was proposed.",
                    409,
                    {"patch_id": patch_id},
                )
            summary = _action_summary(stored, "apply_patch")
            consume_approval(
                connection,
                approval_id,
                "apply_patch",
                patch_id,
                config_digest(summary),
            )
            backup = _write_private_backup(settings, patch_id, current)
            latest, _ = _read_bytes(target, settings.scan_max_file_bytes)
            if _sha256(latest) != stored["original_sha256"]:
                raise ApiError(
                    "PATCH_SOURCE_CHANGED",
                    "The target file changed while the patch was being applied.",
                    409,
                    {"patch_id": patch_id},
                )
            _atomic_replace(
                target,
                str(stored["proposed_content"]).encode("utf-8"),
                original_mode,
            )
            replaced = True
            connection.execute(
                """
                UPDATE patches SET status = ?, backup_path = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (PATCH_APPLIED, str(backup), patch_id),
            )
    except Exception:
        if replaced and backup is not None and target is not None and original_mode is not None:
            restored, _ = _read_bytes(backup, settings.scan_max_file_bytes)
            _atomic_replace(target, restored, original_mode)
        raise
    return get_patch(database, patch_id)


def rollback_patch(
    database: Database,
    settings: Settings,
    patch_id: str,
    approval_id: Optional[str] = None,
) -> Dict[str, object]:
    patch = get_patch(database, patch_id)
    if approval_id is None:
        if patch["status"] != PATCH_APPLIED:
            raise _invalid_status(patch_id, patch["status"], [PATCH_APPLIED])
        _, target = _target_for_patch(database, settings, patch)
        current, _ = _read_bytes(target, settings.scan_max_file_bytes)
        if _sha256(current) != patch["proposed_sha256"]:
            raise ApiError(
                "PATCH_SOURCE_CHANGED",
                "The applied file changed before rollback approval.",
                409,
                {"patch_id": patch_id},
            )
        backup = _read_backup(
            settings, patch_id, patch["backup_path"], settings.scan_max_file_bytes
        )
        if _sha256(backup) != patch["original_sha256"]:
            raise ApiError(
                "PATCH_BACKUP_CHANGED", "The recorded patch backup has changed.", 409
            )
        return _request_action_approval(
            database,
            settings,
            patch,
            "rollback_patch",
            PATCH_PENDING_ROLLBACK,
        )

    target: Optional[Path] = None
    current_mode: Optional[int] = None
    replaced = False
    try:
        with database.transaction() as connection:
            row = connection.execute(
                "SELECT * FROM patches WHERE id = ?", (patch_id,)
            ).fetchone()
            if row is None:
                raise ApiError(
                    "PATCH_NOT_FOUND", "The requested patch was not found.", 404
                )
            stored = _decode_patch(dict(row))
            if stored["status"] != PATCH_PENDING_ROLLBACK:
                raise _invalid_status(
                    patch_id, stored["status"], [PATCH_PENDING_ROLLBACK]
                )
            _, target = _target_for_patch(database, settings, stored)
            current, current_mode = _read_bytes(
                target, settings.scan_max_file_bytes
            )
            if _sha256(current) != stored["proposed_sha256"]:
                raise ApiError(
                    "PATCH_SOURCE_CHANGED",
                    "The applied file changed before rollback.",
                    409,
                    {"patch_id": patch_id},
                )
            backup = _read_backup(
                settings,
                patch_id,
                stored["backup_path"],
                settings.scan_max_file_bytes,
            )
            if _sha256(backup) != stored["original_sha256"]:
                raise ApiError(
                    "PATCH_BACKUP_CHANGED",
                    "The recorded patch backup has changed.",
                    409,
                )
            summary = _action_summary(stored, "rollback_patch")
            consume_approval(
                connection,
                approval_id,
                "rollback_patch",
                patch_id,
                config_digest(summary),
            )
            latest, _ = _read_bytes(target, settings.scan_max_file_bytes)
            if _sha256(latest) != stored["proposed_sha256"]:
                raise ApiError(
                    "PATCH_SOURCE_CHANGED",
                    "The applied file changed while rollback was running.",
                    409,
                    {"patch_id": patch_id},
                )
            _atomic_replace(target, backup, current_mode)
            replaced = True
            connection.execute(
                """
                UPDATE patches SET status = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (PATCH_ROLLED_BACK, patch_id),
            )
    except Exception:
        if replaced and target is not None and current_mode is not None:
            proposed = str(patch["proposed_content"]).encode("utf-8")
            _atomic_replace(target, proposed, current_mode)
        raise
    return get_patch(database, patch_id)
