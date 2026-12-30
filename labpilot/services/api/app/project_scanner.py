import ast
import fnmatch
import hashlib
import os
import re
from configparser import RawConfigParser
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set, Tuple
from urllib.parse import urlsplit, urlunsplit


IGNORED_DIRECTORIES = {
    ".git",
    ".hg",
    ".mypy_cache",
    ".pytest_cache",
    ".svn",
    ".tox",
    ".venv",
    "__pycache__",
    "build",
    "dist",
    "node_modules",
    "venv",
}
DEPENDENCY_FILES = {
    "environment.yml",
    "environment.yaml",
    "poetry.lock",
    "pyproject.toml",
    "requirements.txt",
    "setup.cfg",
    "setup.py",
}
STRONG_TRAIN_STEMS = {"fit", "train", "trainer"}
WEAK_TRAIN_STEMS = {"main", "run"}
EVALUATION_STEMS = {"eval", "evaluate", "evaluation", "test", "validate"}
MODEL_MARKERS = {"model", "models", "network", "networks", "module", "modules"}
DATASET_MARKERS = {"data", "dataset", "datasets", "dataloader", "loaders"}
CHECKPOINT_MARKERS = {"checkpoint", "checkpoints", "ckpt", "ckpts", "weights"}


class ScanError(ValueError):
    def __init__(self, error_code: str, message: str, status_code: int) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.status_code = status_code


@dataclass(frozen=True)
class ScanLimits:
    max_depth: int
    max_files: int
    max_file_bytes: int
    include_patterns: Tuple[str, ...]


@dataclass(frozen=True)
class PythonFacts:
    imports_torch: bool
    has_main_guard: bool
    has_training_call: bool
    defines_model: bool
    defines_dataset: bool


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def resolve_project_root(value: str, allowed_roots: Iterable[Path]) -> Path:
    requested = Path(value).expanduser()
    if not requested.is_absolute():
        raise ScanError(
            "PROJECT_PATH_INVALID", "project_path must be an absolute path", 422
        )
    try:
        project_root = requested.resolve(strict=True)
    except OSError as error:
        raise ScanError(
            "PROJECT_PATH_NOT_FOUND", "project_path does not exist", 404
        ) from error
    if not project_root.is_dir():
        raise ScanError(
            "PROJECT_PATH_INVALID", "project_path must be a directory", 422
        )
    if not any(_is_relative_to(project_root, root) for root in allowed_roots):
        raise ScanError(
            "PROJECT_PATH_NOT_ALLOWED",
            "project_path is outside configured allowed roots",
            403,
        )
    return project_root


def _python_facts(path: Path, max_file_bytes: int) -> Optional[PythonFacts]:
    try:
        if path.stat().st_size > max_file_bytes:
            return None
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(path))
    except (OSError, UnicodeError, SyntaxError):
        return None

    imports_torch = False
    has_main_guard = False
    has_training_call = False
    defines_model = False
    defines_dataset = False

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports_torch = imports_torch or any(
                alias.name == "torch" or alias.name.startswith("torch.")
                for alias in node.names
            )
        elif isinstance(node, ast.ImportFrom):
            imports_torch = imports_torch or (
                node.module == "torch"
                or (node.module is not None and node.module.startswith("torch."))
            )
        elif isinstance(node, ast.If) and isinstance(node.test, ast.Compare):
            left = node.test.left
            comparisons = node.test.comparators
            has_main_guard = has_main_guard or (
                isinstance(left, ast.Name)
                and left.id == "__name__"
                and len(node.test.ops) == 1
                and isinstance(node.test.ops[0], ast.Eq)
                and len(comparisons) == 1
                and isinstance(comparisons[0], ast.Constant)
                and comparisons[0].value == "__main__"
            )
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            name = node.name.lower()
            has_training_call = has_training_call or name in {
                "fit",
                "train",
                "train_epoch",
                "training_step",
            }
        elif isinstance(node, ast.ClassDef):
            name = node.name.lower()
            base_names = {
                base.id.lower()
                for base in node.bases
                if isinstance(base, ast.Name)
            }
            attribute_bases = {
                base.attr.lower()
                for base in node.bases
                if isinstance(base, ast.Attribute)
            }
            defines_model = defines_model or (
                "model" in name
                or "module" in name
                or "nn.module" in name
                or "module" in base_names
                or "module" in attribute_bases
            )
            defines_dataset = defines_dataset or (
                "dataset" in name
                or "dataloader" in name
                or "dataset" in base_names
                or "dataset" in attribute_bases
            )

    return PythonFacts(
        imports_torch=imports_torch,
        has_main_guard=has_main_guard,
        has_training_call=has_training_call,
        defines_model=defines_model,
        defines_dataset=defines_dataset,
    )


def _relative(path: Path, root: Path) -> str:
    return path.relative_to(root).as_posix()


def _walk_project(root: Path, limits: ScanLimits) -> Tuple[List[Path], List[str], bool]:
    files: List[Path] = []
    checkpoint_dirs: Set[str] = set()
    truncated = False
    stack: List[Tuple[Path, int]] = [(root, 0)]

    while stack:
        directory, depth = stack.pop()
        try:
            entries = sorted(os.scandir(directory), key=lambda entry: entry.name.lower())
        except OSError:
            continue
        child_directories: List[Path] = []
        for entry in entries:
            if entry.is_symlink():
                continue
            if entry.is_dir(follow_symlinks=False):
                name = entry.name.lower()
                relative = _relative(Path(entry.path), root)
                if name in CHECKPOINT_MARKERS:
                    checkpoint_dirs.add(relative)
                if depth < limits.max_depth and name not in IGNORED_DIRECTORIES:
                    child_directories.append(Path(entry.path))
                continue
            if not entry.is_file(follow_symlinks=False):
                continue
            path = Path(entry.path)
            if (
                entry.name.lower() not in DEPENDENCY_FILES
                and not any(
                    fnmatch.fnmatch(entry.name.lower(), pattern)
                    for pattern in limits.include_patterns
                )
            ):
                continue
            if len(files) >= limits.max_files:
                truncated = True
                break
            files.append(path)
        if truncated:
            break
        for child in reversed(child_directories):
            stack.append((child, depth + 1))

    return files, sorted(checkpoint_dirs), truncated


def _safe_remote(value: str) -> str:
    try:
        parsed = urlsplit(value)
    except ValueError:
        return value
    if not parsed.scheme or parsed.hostname is None:
        return value
    host = parsed.hostname
    if parsed.port is not None:
        host = "{}:{}".format(host, parsed.port)
    return urlunsplit((parsed.scheme, host, parsed.path, "", ""))


def _git_metadata(root: Path, max_file_bytes: int) -> Tuple[Optional[str], Optional[str]]:
    git_directory = root / ".git"
    if git_directory.is_symlink() or not git_directory.is_dir():
        return None, None
    commit: Optional[str] = None
    try:
        head = (git_directory / "HEAD").read_text(encoding="utf-8").strip()
        if head.startswith("ref: "):
            reference = Path(head[5:])
            if not reference.is_absolute() and ".." not in reference.parts:
                reference_path = git_directory / reference
                if (
                    not reference_path.is_symlink()
                    and reference_path.is_file()
                    and reference_path.stat().st_size <= max_file_bytes
                ):
                    commit = reference_path.read_text(encoding="utf-8").strip()
                else:
                    packed_refs = git_directory / "packed-refs"
                    if (
                        not packed_refs.is_symlink()
                        and packed_refs.is_file()
                        and packed_refs.stat().st_size <= max_file_bytes
                    ):
                        reference_name = reference.as_posix()
                        for line in packed_refs.read_text(encoding="utf-8").splitlines():
                            if line.startswith(("#", "^")):
                                continue
                            parts = line.split(" ", 1)
                            if len(parts) == 2 and parts[1] == reference_name:
                                commit = parts[0]
                                break
        else:
            commit = head
    except (OSError, UnicodeError):
        commit = None
    if commit is not None and not re.fullmatch(r"[0-9a-fA-F]{40,64}", commit):
        commit = None

    remote: Optional[str] = None
    config_path = git_directory / "config"
    try:
        if (
            not config_path.is_symlink()
            and config_path.is_file()
            and config_path.stat().st_size <= max_file_bytes
        ):
            parser = RawConfigParser()
            parser.read(config_path, encoding="utf-8")
            value = parser.get('remote "origin"', "url", fallback="").strip()
            remote = _safe_remote(value) if value else None
    except (OSError, UnicodeError, ValueError):
        remote = None
    return commit, remote


def scan_project(root: Path, limits: ScanLimits) -> Dict[str, object]:
    files, checkpoint_dirs, truncated = _walk_project(root, limits)
    train_entries: List[Dict[str, object]] = []
    model_files: Set[str] = set()
    config_files: Set[str] = set()
    dataset_files: Set[str] = set()
    evaluation_files: Set[str] = set()
    dependency_files: Set[str] = set()
    torch_evidence = False

    for path in files:
        relative = _relative(path, root)
        name = path.name.lower()
        stem = path.stem.lower()
        parts = {part.lower() for part in path.relative_to(root).parts[:-1]}

        if path.suffix.lower() in {".json", ".toml", ".yaml", ".yml"}:
            config_files.add(relative)
        if name in DEPENDENCY_FILES:
            dependency_files.add(relative)
        if path.suffix.lower() != ".py":
            continue

        facts = _python_facts(path, limits.max_file_bytes)
        if facts is None:
            continue
        torch_evidence = torch_evidence or facts.imports_torch

        score = 0.0
        reasons: List[str] = []
        strong_training_name = (
            stem in STRONG_TRAIN_STEMS
            or stem.startswith("train_")
            or stem.endswith("_train")
        )
        weak_training_name = stem in WEAK_TRAIN_STEMS
        if strong_training_name:
            score += 0.45
            reasons.append("training filename")
        elif weak_training_name and (
            facts.has_training_call or facts.has_main_guard or facts.imports_torch
        ):
            score += 0.2
            reasons.append("possible training filename")
        if facts.has_training_call:
            score += 0.25
            reasons.append("training function")
        if facts.has_main_guard:
            score += 0.15
            reasons.append("main entry guard")
        if facts.imports_torch:
            score += 0.15
            reasons.append("PyTorch import")
        if score >= 0.45:
            train_entries.append(
                {
                    "file": relative,
                    "confidence": round(min(score, 1.0), 2),
                    "reasons": reasons,
                }
            )

        if facts.defines_model or parts.intersection(MODEL_MARKERS) or stem.startswith("model"):
            model_files.add(relative)
        if facts.defines_dataset or parts.intersection(DATASET_MARKERS) or "dataset" in stem:
            dataset_files.add(relative)
        if stem in EVALUATION_STEMS or stem.startswith("eval_"):
            evaluation_files.add(relative)

    train_entries.sort(key=lambda item: (-float(item["confidence"]), str(item["file"])))
    framework = "pytorch" if torch_evidence else "unknown"
    current_commit, git_remote = _git_metadata(root, limits.max_file_bytes)
    identity = hashlib.sha256(str(root).encode("utf-8")).hexdigest()[:16]
    return {
        "project_id": "project_{}".format(identity),
        "name": root.name,
        "path": str(root),
        "framework": framework,
        "git_remote": git_remote,
        "current_commit": current_commit,
        "train_entries": train_entries,
        "model_files": sorted(model_files),
        "config_files": sorted(config_files),
        "dataset_files": sorted(dataset_files),
        "checkpoint_dirs": checkpoint_dirs,
        "evaluation_files": sorted(evaluation_files),
        "dependency_files": sorted(dependency_files),
        "scanned_file_count": len(files),
        "truncated": truncated,
    }
