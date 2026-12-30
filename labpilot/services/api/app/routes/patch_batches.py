from typing import List, Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from ..patch_batches import apply_batch, batch_statuses, create_batch, prepare_batch, preview_batch, reject_batch, run_batch_checks


class BatchScope(BaseModel):
    scope: str = Field(min_length=1, max_length=120)


class BatchStatus(BatchScope):
    ids: List[str] = Field(min_length=1, max_length=100)


class BatchFile(BaseModel):
    path: str = Field(min_length=1, max_length=250)
    content: str = Field(max_length=12288)
    expected_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class BatchProposal(BatchScope):
    project_id: str = Field(min_length=1, max_length=120)
    files: List[BatchFile] = Field(min_length=1, max_length=4)
    reason: str = Field(min_length=1, max_length=2200)
    parent_id: Optional[str] = Field(default=None, min_length=1, max_length=120)
    rebase: bool = False


class BatchChecks(BatchScope):
    python_path: str = Field(min_length=1, max_length=2048)
    test_path: str = Field(min_length=1, max_length=250)
    smoke_path: str = Field(min_length=1, max_length=250)


class BatchDecision(BatchScope):
    approval_id: str = Field(min_length=1, max_length=120)


router = APIRouter(prefix="/patch-batches", tags=["team patches"])


@router.post("")
def create(request: Request, payload: BatchProposal) -> dict:
    return create_batch(request.app.state.database, request.app.state.settings, payload.scope,
                        payload.project_id, [item.model_dump() for item in payload.files], payload.reason, payload.parent_id, payload.rebase)


@router.post("/status")
def statuses(request: Request, payload: BatchStatus) -> list:
    return batch_statuses(request.app.state.database, payload.scope, payload.ids)


@router.post("/{id}/preview")
def preview(request: Request, id: str, payload: BatchScope) -> dict:
    return preview_batch(request.app.state.database, payload.scope, id)


@router.post("/{id}/checks")
def checks(request: Request, id: str, payload: BatchChecks) -> dict:
    return run_batch_checks(request.app.state.database, request.app.state.settings, payload.scope, id,
                            payload.python_path, payload.test_path, payload.smoke_path)


@router.post("/{id}/prepare")
def prepare(request: Request, id: str, payload: BatchScope) -> dict:
    return prepare_batch(request.app.state.database, request.app.state.settings, payload.scope, id)


@router.post("/{id}/apply")
def apply(request: Request, id: str, payload: BatchDecision) -> dict:
    return apply_batch(request.app.state.database, request.app.state.settings, payload.scope, id, payload.approval_id)


@router.post("/{id}/reject")
def reject(request: Request, id: str, payload: BatchDecision) -> dict:
    return reject_batch(request.app.state.database, payload.scope, id, payload.approval_id)
