"""Versioned team patches using the existing patch validation and approval primitives."""
import difflib
import json
import shutil
import stat
import uuid

from .errors import ApiError
from .experiments import config_digest, consume_approval, new_id, request_approval
from .patches import (
    _atomic_replace, _install_replacement, _isolated_environment, _mirror_project, _normalize_relative_path,
    _ordinary_path, _private_patch_directory, _project_root, _read_bytes, _read_text,
    _run_bounded, _sha256, _stage_replacement, _validate_pytest_command, _syntax_validation,
)

ACTION = "apply_patch_batch"
CHECKABLE = {"VALIDATED", "TEST_FAILED", "SMOKE_FAILED", "APPLY_FAILED", "RECOVERED"}
INACTIVE = {"APPLIED", "APPLYING", "RECOVERY_REQUIRED"}


def _fail(code, message, detail=None):
    return ApiError(code, message, 409, detail)


def _load(connection, id, scope=None):
    row = connection.execute("SELECT * FROM patch_batches WHERE id = ?", (id,)).fetchone()
    if row is None or (scope is not None and row["scope"] != scope):
        raise ApiError("PATCH_BATCH_NOT_FOUND", "The conversation has no such patch version.", 404)
    batch = dict(row)
    batch["data"] = json.loads(batch["data"])
    return batch


def _current(batch):
    if batch["superseded_by"]:
        raise _fail("PATCH_BATCH_STALE", "This patch version has been superseded.", {"version": batch["version"]})


def _status(connection, batch, status):
    connection.execute("UPDATE patch_batches SET status = ?, data = ? WHERE id = ?",
                       (status, json.dumps(batch["data"]), batch["id"]))


def _public(batch, diff=False):
    data = batch["data"]
    items = ["path", "original_sha256", "proposed_sha256", "validation"]
    if diff:
        items.append("diff_text")
    return {
        "id": batch["id"], "project_id": batch["project_id"], "version": batch["version"],
        "parent_id": batch["parent_id"], "superseded_by": batch["superseded_by"],
        "status": "SUPERSEDED" if batch["superseded_by"] else batch["status"],
        "reason": data["reason"], "files": [{key: item[key] for key in items} for item in data["files"]],
        **{key: data[key] for key in ("approval_id", "approval_summary", "failure", "recovery") if key in data and not batch["superseded_by"]},
    }


def preview_batch(database, scope, id):
    with database.connect() as connection:
        return _public(_load(connection, id, scope), diff=True)


def batch_statuses(database, scope, ids):
    with database.connect() as connection:
        versions = [_public(_load(connection, id, scope)) for id in ids]
    keys = ("id", "status", "superseded_by", "approval_id", "approval_summary", "failure", "recovery")
    return [{key: version[key] for key in keys if key in version} for version in versions]


def _paths(root, file):
    relative, canonical = _normalize_relative_path(file["path"])
    if canonical != file["path"] or relative.suffix.lower() not in {".py", ".json", ".toml"} or any(
        part.startswith((".", "-")) or part.lower() in {"node_modules", "venv", "secrets", "credentials"}
        for part in relative.parts
    ):
        raise ApiError("PATCH_BATCH_PATH_INVALID", "Select a project-relative Python, JSON or TOML file.", 422)
    return _ordinary_path(root, relative)


def _fingerprint(path):
    metadata = path.lstat()
    if not stat.S_ISREG(metadata.st_mode):
        raise OSError("The selected file is no longer a regular file.")
    # A rename can change ctime. Device/inode and mtime survive our rename.
    return {
        "device": metadata.st_dev, "inode": metadata.st_ino,
        "mode": stat.S_IMODE(metadata.st_mode), "mtime_ns": metadata.st_mtime_ns,
        "size": metadata.st_size,
    }


def _read_fingerprint(path, limit):
    before = _fingerprint(path)
    content, _ = _read_bytes(path, limit)
    if before != _fingerprint(path):
        raise _fail("PATCH_SOURCE_CHANGED", "A selected file changed while it was being read.")
    return _sha256(content), before


def _snapshot(database, settings, batch):
    _, root = _project_root(database, settings, batch["project_id"])
    originals = {}
    for item in batch["data"]["files"]:
        digest, fingerprint = _read_fingerprint(_paths(root, item), settings.scan_max_file_bytes)
        if digest != item["original_sha256"]:
            raise _fail("PATCH_SOURCE_CHANGED", "A selected source changed. No version was applied.", {"path": item["path"]})
        originals[item["path"]] = fingerprint
    return root, originals


def create_batch(database, settings, scope, project_id, files, reason, parent_id=None, rebase=False):
    _, root = _project_root(database, settings, project_id)
    if len({item["path"] for item in files}) != len(files):
        raise ApiError("PATCH_BATCH_DUPLICATE", "Each selected file must appear exactly once.", 422)
    if rebase and not parent_id:
        raise ApiError("PATCH_BATCH_SCOPE", "Rebasing requires an existing version.", 422)
    manifest = []
    for item in sorted(files, key=lambda file: file["path"]):
        original, raw, _ = _read_text(_paths(root, item), min(12288, settings.scan_max_file_bytes))
        expected = item["expected_sha256"]
        if _sha256(raw) != expected:
            raise _fail("PATCH_SOURCE_CHANGED", "A selected source changed while drafting.", {"path": item["path"]})
        content = item["content"]
        try:
            proposed = content.encode("utf-8")
        except UnicodeEncodeError as error:
            raise ApiError("PATCH_BATCH_CONTENT", "Each proposed file must be UTF-8 text.", 422) from error
        if "\x00" in content or len(proposed) > min(12288, settings.scan_max_file_bytes):
            raise ApiError("PATCH_BATCH_CONTENT", "Each proposed file must be UTF-8 and at most 12 KiB.", 422)
        path = item["path"]
        manifest.append({
            "path": path, "original_content": original, "proposed_content": content,
            "original_sha256": expected, "proposed_sha256": _sha256(proposed),
            "diff_text": "".join(difflib.unified_diff(original.splitlines(keepends=True), content.splitlines(keepends=True),
                                                      fromfile="a/" + path, tofile="b/" + path)),
            "validation": _syntax_validation(path, content, True),
        })
    if any(sum(len(item[key].encode("utf-8")) for item in manifest) > 24576 for key in ("original_content", "proposed_content")):
        raise ApiError("PATCH_BATCH_CONTENT", "Each set of selected files must total at most 24 KiB.", 422)
    if all(item["original_sha256"] == item["proposed_sha256"] for item in manifest):
        raise ApiError("PATCH_NO_CHANGES", "The version does not change any selected file.", 422)
    id = new_id("patch_batch")
    with database.transaction() as connection:
        version = 1
        if parent_id:
            parent = _load(connection, parent_id, scope)
            _current(parent)
            if parent["project_id"] != project_id or parent["status"] in INACTIVE:
                raise _fail("PATCH_BATCH_CLOSED", "This version cannot be revised.")
            keys = ("path",) if rebase else ("path", "original_sha256")
            before = [tuple(item[key] for key in keys) for item in parent["data"]["files"]]
            if before != [tuple(item[key] for key in keys) for item in manifest]:
                raise _fail("PATCH_BATCH_SCOPE", "A revision must use the same selected files and original hashes.")
            version = parent["version"] + 1
            connection.execute("UPDATE patch_batches SET superseded_by = ? WHERE id = ?", (id, parent_id))
        status = "VALIDATED" if all(item["validation"]["valid"] for item in manifest) else "VALIDATION_FAILED"
        connection.execute(
            "INSERT INTO patch_batches (id, scope, project_id, parent_id, version, status, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (id, scope, project_id, parent_id, version, status, json.dumps({"reason": reason, "files": manifest})),
        )
        return _public(_load(connection, id, scope))


def run_batch_checks(database, settings, scope, id, python_path, test_path, smoke_path):
    with database.connect() as connection:
        batch = _load(connection, id, scope)
    _current(batch)
    if batch["status"] not in CHECKABLE:
        raise _fail("PATCH_BATCH_STATUS", "This version is not ready for checks.")
    root, _ = _snapshot(database, settings, batch)
    test_command = _validate_pytest_command(settings, root, [python_path, "-m", "pytest", test_path])
    entry, canonical = _normalize_relative_path(smoke_path)
    if entry.suffix.lower() != ".py":
        raise ApiError("PATCH_SMOKE_ENTRY_INVALID", "Choose a project-relative Python check.", 422)
    _ordinary_path(root, entry)
    timeout = min(settings.run_timeout_seconds, 90)
    executions = {}
    for name, command, failed in [
        ("test", test_command, "TEST_FAILED"),
        ("smoke", [test_command[0], canonical], "SMOKE_FAILED"),
    ]:
        mirror = _private_patch_directory(settings, id) / (name + "-" + uuid.uuid4().hex)
        try:
            _mirror_project(root, mirror, settings)
            for item in batch["data"]["files"]:
                target = _paths(mirror, item)
                original, mode = _read_bytes(target, settings.scan_max_file_bytes)
                if _sha256(original) != item["original_sha256"]:
                    raise _fail("PATCH_SOURCE_CHANGED", "A selected file changed while preparing checks.", {"path": item["path"]})
                _atomic_replace(target, item["proposed_content"].encode("utf-8"), mode)
            executions[name] = _run_bounded(command, mirror, _isolated_environment(), timeout, settings.max_output_bytes)
        finally:
            shutil.rmtree(mirror, ignore_errors=True)
        if not executions[name]["passed"]:
            status = failed
            break
    else:
        status = "SMOKE_PASSED"
    _snapshot(database, settings, batch)
    with database.transaction() as connection:
        current = _load(connection, id, scope)
        _current(current)
        if current["status"] not in CHECKABLE:
            raise _fail("PATCH_BATCH_STATUS", "The version changed during checks.")
        current["data"]["checks"] = executions
        current["data"].pop("failure", None)
        current["data"].pop("recovery", None)
        if status != "SMOKE_PASSED":
            result = executions["test" if status == "TEST_FAILED" else "smoke"]
            current["data"]["failure"] = {
                "phase": status, "output": (str(result.get("stderr") or "") + "\n" + str(result.get("stdout") or "")).strip()[-1800:],
            }
        _status(connection, current, status)
        return _public(_load(connection, id, scope))


def _summary(batch):
    data = batch["data"]
    return {
        "action": ACTION, "patch_id": batch["id"], "project_id": batch["project_id"], "scope": batch["scope"],
        "version": batch["version"], "parent_id": batch["parent_id"], "checks_digest": config_digest(data["checks"]),
        "files": [{**{key: item[key] for key in ("path", "original_sha256", "proposed_sha256")},
                   "diff_sha256": _sha256(item["diff_text"].encode("utf-8"))} for item in data["files"]],
    }


def prepare_batch(database, settings, scope, id):
    with database.connect() as connection:
        batch = _load(connection, id, scope)
    _current(batch)
    if batch["status"] == "PENDING_APPLY_APPROVAL":
        return _public(batch)
    if batch["status"] != "SMOKE_PASSED":
        raise _fail("PATCH_BATCH_STATUS", "Run successful checks before approval.")
    _snapshot(database, settings, batch)
    summary = _summary(batch)
    approval = request_approval(database, settings, ACTION, id, config_digest(summary))
    with database.transaction() as connection:
        current = _load(connection, id, scope)
        _current(current)
        if current["status"] != "SMOKE_PASSED" or _summary(current) != summary:
            raise _fail("PATCH_BATCH_STATUS", "The version changed before approval.")
        current["data"].update(approval_id=approval["id"], approval_summary=summary)
        _status(connection, current, "PENDING_APPLY_APPROVAL")
        return _public(_load(connection, id, scope))


def reject_batch(database, scope, id, approval_id):
    with database.transaction() as connection:
        batch = _load(connection, id, scope)
        _current(batch)
        approval = connection.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
        if batch["status"] != "PENDING_APPLY_APPROVAL" or batch["data"].get("approval_id") != approval_id or not approval or approval["status"] != "REJECTED":
            raise _fail("PATCH_BATCH_APPROVAL", "This rejection does not match the current patch version.")
        batch["data"].pop("approval_id", None)
        batch["data"].pop("approval_summary", None)
        _status(connection, batch, "REJECTED")
        return _public(_load(connection, id, scope))


def _staged_path(target, entry):
    name = entry.get("temporary", "")
    if not name.startswith(".labpilot-patch-") or "/" in name:
        raise ValueError("Invalid replacement journal.")
    return target.with_name(name)


def _cleanup_staged(root, batch):
    journal = batch["data"].get("journal", {})
    for item in batch["data"]["files"]:
        entry = journal.get(item["path"], {})
        if "staged" not in entry:
            continue
        try:
            temporary = _staged_path(_paths(root, item), entry)
            if _fingerprint(temporary) == entry["staged"]:
                temporary.unlink()
        except (ApiError, OSError, ValueError):
            continue


def _restore(settings, root, batch, attempted):
    data = batch["data"]
    report = {"restored": [], "conflicts": []}
    for item in reversed(attempted):
        path = item["path"]
        entry = data.get("journal", {}).get(path)
        mode = entry["original"]["mode"] if entry else data.get("modes", {}).get(path)
        try:
            target = _paths(root, item)
            digest, fingerprint = _read_fingerprint(target, settings.scan_max_file_bytes)
            if digest == item["original_sha256"] and (mode is None or fingerprint["mode"] == mode):
                continue
            if not entry:
                reason = "ownership_unverified"
            elif digest != item["proposed_sha256"] or fingerprint != entry.get("staged"):
                reason = "external_change"
            else:
                replacement = _stage_replacement(target, item["original_content"].encode("utf-8"), mode)
                try:
                    if _read_fingerprint(target, settings.scan_max_file_bytes) != (digest, fingerprint):
                        report["conflicts"].append({"path": path, "reason": "external_change"})
                        continue
                    _install_replacement(target, replacement)
                finally:
                    replacement.unlink(missing_ok=True)
                report["restored"].append(path)
                continue
        except (ApiError, OSError, ValueError):
            reason = "restore_failed"
        report["conflicts"].append({"path": path, "reason": reason})
    return report


def _finish(connection, batch, status):
    for key in ("modes", "journal", "approval_id", "approval_summary"):
        batch["data"].pop(key, None)
    _status(connection, batch, status)


def apply_batch(database, settings, scope, id, approval_id):
    # The journal records the identity of each replacement before any target can change.
    root = None
    try:
        with database.transaction() as connection:
            batch = _load(connection, id, scope)
            _current(batch)
            if batch["status"] != "PENDING_APPLY_APPROVAL" or batch["data"].get("approval_id") != approval_id:
                raise _fail("PATCH_BATCH_APPROVAL", "This approval does not match the current patch version.")
            root, originals = _snapshot(database, settings, batch)
            consume_approval(connection, approval_id, ACTION, id, config_digest(_summary(batch)))
            journal = batch["data"]["journal"] = {}
            for item in batch["data"]["files"]:
                path = item["path"]
                entry = journal[path] = {"original": originals[path]}
                if item["original_sha256"] != item["proposed_sha256"]:
                    temporary = _stage_replacement(_paths(root, item), item["proposed_content"].encode("utf-8"),
                                                   originals[path]["mode"])
                    try:
                        entry.update(temporary=temporary.name, staged=_fingerprint(temporary))
                    except OSError:
                        temporary.unlink(missing_ok=True)
                        raise
            _status(connection, batch, "APPLYING")
    except Exception:
        if root is not None:
            _cleanup_staged(root, batch)
        raise

    attempted = []
    failure = None
    with database.transaction() as connection:
        batch = _load(connection, id, scope)
        if batch["status"] != "APPLYING":
            raise _fail("PATCH_BATCH_STATUS", "This batch is no longer applying.")
        try:
            root, current = _snapshot(database, settings, batch)
            if current != originals:
                raise _fail("PATCH_SOURCE_CHANGED", "A selected file changed before apply.")
            for item in batch["data"]["files"]:
                path = item["path"]
                entry = journal[path]
                if "staged" not in entry:
                    continue
                target = _paths(root, item)
                temporary = _staged_path(target, entry)
                if _read_fingerprint(temporary, settings.scan_max_file_bytes) != (item["proposed_sha256"], entry["staged"]):
                    raise _fail("PATCH_SOURCE_CHANGED", "A staged replacement changed during apply.", {"path": path})
                if _read_fingerprint(target, settings.scan_max_file_bytes) != (item["original_sha256"], entry["original"]):
                    raise _fail("PATCH_SOURCE_CHANGED", "A selected file changed during apply.", {"path": path})
                attempted.append(item)
                _install_replacement(target, temporary)
        except Exception:
            report = _restore(settings, root, batch, attempted)
            paths = [conflict["path"] for conflict in report["conflicts"]]
            batch["data"]["failure"] = {"phase": "ROLLBACK" if paths else "APPLY", "paths": paths}
            if paths:
                batch["data"]["recovery"] = report
            _cleanup_staged(root, batch)
            _finish(connection, batch, "RECOVERY_REQUIRED" if paths else "APPLY_FAILED")
            failure = _fail("PATCH_BATCH_RECOVERY_REQUIRED" if paths else "PATCH_BATCH_APPLY_FAILED",
                            "Apply failed. Files requiring manual recovery are listed." if paths else "Apply failed. No partial patch was left.",
                            {"paths": paths})
        else:
            _cleanup_staged(root, batch)
            _finish(connection, batch, "APPLIED")
        result = _public(_load(connection, id, scope))
    if failure:
        raise failure
    return result


def recover_patch_batches(database, settings):
    with database.transaction() as connection:
        for row in connection.execute("SELECT id FROM patch_batches WHERE status = 'APPLYING'").fetchall():
            batch = _load(connection, row["id"])
            files = batch["data"]["files"]
            try:
                _, root = _project_root(database, settings, batch["project_id"])
            except ApiError:
                report = {"restored": [], "conflicts": [{"path": item["path"], "reason": "restore_failed"} for item in files]}
            else:
                report = _restore(settings, root, batch, files)
                _cleanup_staged(root, batch)
            batch["data"]["recovery"] = report
            _finish(connection, batch, "RECOVERY_REQUIRED" if report["conflicts"] else "RECOVERED")
