from argparse import Namespace
from io import StringIO

import pytest

from scripts import windows_nvidia_acceptance as acceptance


def test_hardware_acceptance_fails_closed_without_interactive_approval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    responses = iter(
        [
            {
                "torch": {"cuda_available": True},
                "gpus": [{"index": 0, "name": "NVIDIA RTX 4090"}],
            },
            {"project_id": "project-1"},
            {"id": "experiment-1"},
            {"status": "VALIDATED"},
            {"id": "run-1", "approval": {"id": "approval-1"}},
        ]
    )
    monkeypatch.setattr(acceptance, "request_json", lambda *args, **kwargs: next(responses))
    monkeypatch.setattr(
        acceptance.argparse.ArgumentParser,
        "parse_args",
        lambda self: Namespace(
            base_url="http://127.0.0.1:8080/api/v1",
            project="C:/project",
            python="C:/python.exe",
            train_entry="train.py",
            gpu=0,
            timeout=10,
            train_args=[],
        ),
    )
    monkeypatch.setattr(acceptance.sys, "stdin", StringIO())

    with pytest.raises(RuntimeError, match="Interactive approval"):
        acceptance.main()


def test_hardware_acceptance_rejects_unavailable_cuda(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        acceptance,
        "request_json",
        lambda *args, **kwargs: {"torch": {"cuda_available": False}, "gpus": []},
    )
    monkeypatch.setattr(
        acceptance.argparse.ArgumentParser,
        "parse_args",
        lambda self: Namespace(
            base_url="http://127.0.0.1:8080/api/v1",
            project="C:/project",
            python="C:/python.exe",
            train_entry="train.py",
            gpu=0,
            timeout=10,
            train_args=[],
        ),
    )

    with pytest.raises(RuntimeError, match="CUDA unavailable"):
        acceptance.main()
