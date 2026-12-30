from fastapi import APIRouter, Request

from ..environment import probe_environment
from ..errors import ApiError
from ..schemas import InspectEnvironmentRequest


router = APIRouter(prefix="/environment", tags=["environment"])


@router.post("/inspect")
def inspect_environment(request: Request, payload: InspectEnvironmentRequest) -> dict:
    settings = request.app.state.settings
    python_path = payload.python_path or str(settings.allowed_python_executables[0])
    try:
        return probe_environment(
            python_path,
            settings.allowed_python_executables,
            gpu_index=payload.gpu_index,
            timeout_seconds=payload.timeout_seconds,
        )
    except ValueError as error:
        raise ApiError(
            "ENVIRONMENT_REQUEST_INVALID",
            str(error),
            422,
            {"python_path": python_path, "gpu_index": payload.gpu_index},
            "Choose an allowlisted Python executable and a non-negative GPU index.",
        ) from error


@router.get("/gpu")
def inspect_gpu(request: Request, gpu_index: int = 0) -> dict:
    settings = request.app.state.settings
    if gpu_index < 0:
        raise ApiError("GPU_INDEX_INVALID", "gpu_index must be non-negative.", 422)
    result = probe_environment(
        settings.allowed_python_executables[0],
        settings.allowed_python_executables,
        gpu_index=gpu_index,
    )
    return {
        "gpu_index": gpu_index,
        "gpus": result["gpus"],
        "torch": result["torch"],
        "warnings": result["warnings"],
    }
