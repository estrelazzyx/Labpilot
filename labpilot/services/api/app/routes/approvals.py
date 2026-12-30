from fastapi import APIRouter, Request

from ..experiments import decide_approval, get_approval
from ..schemas import ApprovalDecisionRequest


router = APIRouter(prefix="/approvals", tags=["approvals"])


@router.get("/{approval_id}")
def get(request: Request, approval_id: str) -> dict:
    return get_approval(request.app.state.database, approval_id)


@router.post("/{approval_id}/decision")
def decide(
    request: Request,
    approval_id: str,
    payload: ApprovalDecisionRequest,
) -> dict:
    return decide_approval(
        request.app.state.database,
        approval_id,
        payload.approved,
        payload.reason,
    )
