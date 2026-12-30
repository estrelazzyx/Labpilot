from pathlib import Path

import pytest

from app.project_scanner import (
    ScanError,
    ScanLimits,
    resolve_project_root,
    scan_project,
)


def write_fixture_project(project: Path, marker: Path) -> None:
    (project / "models").mkdir(parents=True)
    (project / "datasets").mkdir()
    (project / "configs").mkdir()
    (project / "checkpoints").mkdir()
    (project / "train.py").write_text(
        "from pathlib import Path\n"
        "import torch\n"
        "Path({!r}).write_text('executed')\n"
        "def train():\n"
        "    return None\n"
        "if __name__ == '__main__':\n"
        "    train()\n".format(str(marker)),
        encoding="utf-8",
    )
    (project / "models" / "student.py").write_text(
        "import torch\nclass StudentModel(torch.nn.Module):\n    pass\n",
        encoding="utf-8",
    )
    (project / "datasets" / "cifar.py").write_text(
        "from torch.utils.data import Dataset\nclass CifarDataset(Dataset):\n    pass\n",
        encoding="utf-8",
    )
    (project / "evaluate.py").write_text("def evaluate():\n    pass\n", encoding="utf-8")
    (project / "configs" / "baseline.yaml").write_text("epochs: 1\n", encoding="utf-8")
    (project / "requirements.txt").write_text("torch==2.7.0\n", encoding="utf-8")


def limits(max_files: int = 5000) -> ScanLimits:
    return ScanLimits(
        max_depth=4,
        max_files=max_files,
        max_file_bytes=1048576,
        include_patterns=("*.py", "*.yaml", "*.yml", "*.json", "*.toml"),
    )


def test_scanner_builds_pytorch_profile_without_executing_code(tmp_path: Path) -> None:
    project = tmp_path / "SimKD"
    project.mkdir()
    marker = tmp_path / "executed.txt"
    write_fixture_project(project, marker)

    profile = scan_project(project.resolve(), limits())

    assert profile["name"] == "SimKD"
    assert profile["framework"] == "pytorch"
    assert profile["train_entries"] == [
        {
            "file": "train.py",
            "confidence": 1.0,
            "reasons": [
                "training filename",
                "training function",
                "main entry guard",
                "PyTorch import",
            ],
        }
    ]
    assert profile["model_files"] == ["models/student.py"]
    assert profile["dataset_files"] == ["datasets/cifar.py"]
    assert profile["config_files"] == ["configs/baseline.yaml"]
    assert profile["checkpoint_dirs"] == ["checkpoints"]
    assert profile["evaluation_files"] == ["evaluate.py"]
    assert profile["dependency_files"] == ["requirements.txt"]
    assert profile["truncated"] is False
    assert not marker.exists()


def test_scanner_skips_symbolic_links(tmp_path: Path) -> None:
    project = tmp_path / "project"
    outside = tmp_path / "outside"
    project.mkdir()
    outside.mkdir()
    (outside / "train.py").write_text("import torch\ndef train(): pass\n", encoding="utf-8")
    try:
        (project / "linked.py").symlink_to(outside / "train.py")
        (project / "linked-directory").symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symbolic links are not available")

    profile = scan_project(project.resolve(), limits())

    assert profile["scanned_file_count"] == 0
    assert profile["train_entries"] == []


def test_scanner_marks_exact_file_limit_as_complete(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    for index in range(2):
        (project / "config-{}.json".format(index)).write_text("{}", encoding="utf-8")

    profile = scan_project(project.resolve(), limits(max_files=2))

    assert profile["scanned_file_count"] == 2
    assert profile["truncated"] is False


def test_scanner_enforces_file_limit(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    for index in range(3):
        (project / "config-{}.json".format(index)).write_text("{}", encoding="utf-8")

    profile = scan_project(project.resolve(), limits(max_files=2))

    assert profile["scanned_file_count"] == 2
    assert profile["truncated"] is True


def test_generic_main_file_is_not_training_entry(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    (project / "main.py").write_text(
        "from fastapi import FastAPI\napp = FastAPI()\n",
        encoding="utf-8",
    )

    profile = scan_project(project.resolve(), limits())

    assert profile["train_entries"] == []


def test_pytorch_main_file_with_entry_guard_is_training_entry(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    (project / "main.py").write_text(
        "import torch\ndef execute(): pass\nif __name__ == '__main__': execute()\n",
        encoding="utf-8",
    )

    profile = scan_project(project.resolve(), limits())

    assert profile["train_entries"] == [
        {
            "file": "main.py",
            "confidence": 0.5,
            "reasons": [
                "possible training filename",
                "main entry guard",
                "PyTorch import",
            ],
        }
    ]


def test_non_equality_name_check_is_not_main_guard(tmp_path: Path) -> None:
    project = tmp_path / "project"
    project.mkdir()
    (project / "train.py").write_text(
        "import torch\ndef helper(): pass\nif __name__ != '__main__': helper()\n",
        encoding="utf-8",
    )

    profile = scan_project(project.resolve(), limits())

    assert profile["train_entries"] == [
        {
            "file": "train.py",
            "confidence": 0.6,
            "reasons": ["training filename", "PyTorch import"],
        }
    ]


def test_scanner_reads_git_metadata_without_exposing_remote_credentials(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    git = project / ".git"
    (git / "refs" / "heads").mkdir(parents=True)
    commit = "a" * 40
    (git / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    (git / "refs" / "heads" / "main").write_text(commit + "\n", encoding="utf-8")
    (git / "config").write_text(
        '[remote "origin"]\n'
        "    url = https://user:secret@example.com/org/repo.git?token=hidden\n",
        encoding="utf-8",
    )

    profile = scan_project(project.resolve(), limits())

    assert profile["current_commit"] == commit
    assert profile["git_remote"] == "https://example.com/org/repo.git"
    assert "secret" not in str(profile)
    assert "hidden" not in str(profile)


def test_scanner_ignores_unsafe_git_head_references(tmp_path: Path) -> None:
    project = tmp_path / "project"
    git = project / ".git"
    git.mkdir(parents=True)
    (git / "HEAD").write_text("ref: /etc/passwd\n", encoding="utf-8")
    secret = project / "secret.txt"
    secret.write_text("do-not-read", encoding="utf-8")

    profile = scan_project(project.resolve(), limits())

    assert profile["current_commit"] is None
    assert "do-not-read" not in str(profile)

    (git / "HEAD").write_text("ref: ../../outside\n", encoding="utf-8")
    (project / "train.py").write_text("import torch\n", encoding="utf-8")

    profile = scan_project(project.resolve(), limits())

    assert profile["current_commit"] is None
    assert profile["framework"] == "pytorch"


def test_resolve_project_root_enforces_allowed_roots(tmp_path: Path) -> None:
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()

    assert resolve_project_root(str(allowed), (allowed,)) == allowed.resolve()
    with pytest.raises(ScanError) as outside_error:
        resolve_project_root(str(outside), (allowed,))
    assert outside_error.value.error_code == "PROJECT_PATH_NOT_ALLOWED"
    assert outside_error.value.status_code == 403

    with pytest.raises(ScanError) as relative_error:
        resolve_project_root("relative/project", (allowed,))
    assert relative_error.value.error_code == "PROJECT_PATH_INVALID"
    assert relative_error.value.status_code == 422
