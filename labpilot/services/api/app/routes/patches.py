from fastapi import APIRouter, Request

from ..patches import (
    analyze_code,
    apply_patch,
    get_patch,
    preview_patch,
    propose_patch,
    read_patch_source,
    rollback_patch,
    smoke_patch,
    test_patch,
    validate_patch,
)
from ..schemas import (
    AnalyzeCodeRequest,
    PatchActionRequest,
    ProposePatchRequest,
    SmokePatchRequest,
    TestPatchRequest,
    ValidatePatchRequest,
)


router = APIRouter(prefix="/patches", tags=["patches"])

PUBLIC_PATCH_FIELDS = (
    "id", "project_id", "relative_path", "original_sha256", "proposed_sha256",
    "diff_text", "reason", "status", "validation", "test", "smoke",
    "backup_path", "created_at", "updated_at",
)


def public_patch(patch: dict) -> dict:
    response = {key: patch[key] for key in PUBLIC_PATCH_FIELDS if key in patch}
    for key in ("approval", "approval_summary", "approval_digest"):
        if key in patch:
            response[key] = patch[key]
    return response


@router.post("/analyze")
def analyze(request: Request, payload: AnalyzeCodeRequest) -> dict:
    return analyze_code(
        request.app.state.database,
        request.app.state.settings,
        payload.project_id,
        payload.relative_path,
    )


@router.post("/source")
def source(request: Request, payload: AnalyzeCodeRequest) -> dict:
    return read_patch_source(
        request.app.state.database, request.app.state.settings,
        payload.project_id, payload.relative_path,
    )


@router.post("")
def propose(request: Request, payload: ProposePatchRequest) -> dict:
    return public_patch(propose_patch(
        request.app.state.database,
        request.app.state.settings,
        payload.project_id,
        payload.relative_path,
        payload.proposed_content,
        payload.reason,
        payload.expected_sha256,
    ))


@router.get("/{patch_id}")
def get(request: Request, patch_id: str) -> dict:
    return public_patch(get_patch(request.app.state.database, patch_id))


@router.get("/{patch_id}/preview")
def preview(request: Request, patch_id: str) -> dict:
    return preview_patch(request.app.state.database, patch_id)


@router.post("/{patch_id}/validate")
def validate(request: Request, patch_id: str, payload: ValidatePatchRequest) -> dict:
    return validate_patch(
        request.app.state.database,
        patch_id,
        payload.syntax_check,
    )


@router.post("/{patch_id}/test")
def test(request: Request, patch_id: str, payload: TestPatchRequest) -> dict:
    return test_patch(
        request.app.state.database,
        request.app.state.settings,
        patch_id,
        payload.command_args,
        payload.timeout_seconds,
    )


@router.post("/{patch_id}/smoke")
def smoke(request: Request, patch_id: str, payload: SmokePatchRequest) -> dict:
    return smoke_patch(
        request.app.state.database,
        request.app.state.settings,
        patch_id,
        payload.python_path,
        payload.train_entry,
        payload.command_args,
        payload.environment,
        payload.timeout_seconds,
    )


@router.post("/{patch_id}/apply")
def apply(request: Request, patch_id: str, payload: PatchActionRequest) -> dict:
    return public_patch(apply_patch(
        request.app.state.database,
        request.app.state.settings,
        patch_id,
        payload.approval_id,
    ))


@router.post("/{patch_id}/rollback")
def rollback(request: Request, patch_id: str, payload: PatchActionRequest) -> dict:
    return public_patch(rollback_patch(
        request.app.state.database,
        request.app.state.settings,
        patch_id,
        payload.approval_id,
    ))
