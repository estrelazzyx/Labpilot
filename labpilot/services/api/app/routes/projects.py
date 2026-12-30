from fastapi import APIRouter, Request

from ..errors import ApiError
from ..project_scanner import ScanError, ScanLimits, resolve_project_root, scan_project
from ..schemas import ProjectProfile, ScanProjectRequest


router = APIRouter(prefix="/projects", tags=["projects"])


@router.post("/scan", response_model=ProjectProfile)
def scan(request: Request, payload: ScanProjectRequest) -> ProjectProfile:
    settings = request.app.state.settings
    try:
        root = resolve_project_root(payload.project_path, settings.allowed_roots)
    except ScanError as error:
        raise ApiError(
            error.error_code,
            str(error),
            error.status_code,
            {"project_path": payload.project_path},
            "Choose an existing directory inside LABPILOT_ALLOWED_ROOTS.",
        ) from error

    allowed_patterns = {"*.py", "*.yaml", "*.yml", "*.json", "*.toml"}
    normalized_patterns = tuple(pattern.lower() for pattern in payload.include_patterns)
    invalid_patterns = sorted(set(normalized_patterns).difference(allowed_patterns))
    if invalid_patterns or not normalized_patterns:
        raise ApiError(
            "SCAN_PATTERN_NOT_ALLOWED",
            "include_patterns contains unsupported patterns.",
            422,
            {"unsupported_patterns": invalid_patterns},
            "Use only *.py, *.yaml, *.yml, *.json, and *.toml.",
        )

    requested_max_files = payload.max_files or settings.scan_max_files
    limits = ScanLimits(
        max_depth=payload.scan_depth,
        max_files=min(requested_max_files, settings.scan_max_files),
        max_file_bytes=settings.scan_max_file_bytes,
        include_patterns=normalized_patterns,
    )
    profile = scan_project(root, limits)
    request.app.state.database.save_project(profile)
    return ProjectProfile.model_validate(profile)


@router.get("/{project_id}", response_model=ProjectProfile)
def get_project(request: Request, project_id: str) -> ProjectProfile:
    profile = request.app.state.database.get_project(project_id)
    if profile is None:
        raise ApiError(
            "PROJECT_NOT_FOUND",
            "The requested project was not found.",
            404,
            {"project_id": project_id},
            "Scan the project before requesting its profile.",
        )
    return ProjectProfile.model_validate(profile)
