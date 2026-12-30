from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class ErrorResponse(BaseModel):
    error_code: str
    message: str
    details: Dict[str, object] = Field(default_factory=dict)
    suggestion: Optional[str] = None


class HealthResponse(BaseModel):
    status: str
    database: str
    database_path: str


class ScanProjectRequest(BaseModel):
    project_path: str = Field(min_length=1)
    scan_depth: int = Field(default=4, ge=0, le=32)
    include_patterns: List[str] = Field(
        default_factory=lambda: ["*.py", "*.yaml", "*.yml", "*.json", "*.toml"]
    )
    max_files: Optional[int] = Field(default=None, ge=1, le=100000)


class TrainEntry(BaseModel):
    file: str
    confidence: float
    reasons: List[str]


class ProjectProfile(BaseModel):
    project_id: str
    name: str
    path: str
    framework: str
    git_remote: Optional[str] = None
    current_commit: Optional[str] = None
    train_entries: List[TrainEntry]
    model_files: List[str]
    config_files: List[str]
    dataset_files: List[str]
    checkpoint_dirs: List[str]
    evaluation_files: List[str]
    dependency_files: List[str]
    scanned_file_count: int
    truncated: bool


class CreateExperimentRequest(BaseModel):
    project_id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=200)
    objective: str = Field(min_length=1, max_length=10000)
    config: Dict[str, Any] = Field(default_factory=dict)


class UpdateExperimentRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    objective: Optional[str] = Field(default=None, min_length=1, max_length=10000)
    config: Optional[Dict[str, Any]] = None
    approval_id: Optional[str] = Field(default=None, min_length=1)


class DeleteExperimentRequest(BaseModel):
    reason: str = Field(default="Archived by user.", min_length=1, max_length=2000)
    approval_id: Optional[str] = Field(default=None, min_length=1)


class RunConfiguration(BaseModel):
    python_path: str = Field(min_length=1)
    train_entry: str = Field(min_length=1)
    command_args: List[str] = Field(default_factory=list, max_length=256)
    gpu_id: int = 0
    seed: int = 0
    environment: Dict[str, str] = Field(default_factory=dict)
    run_kind: str = Field(default="formal", pattern="^(smoke|formal)$")


class CreateRunRequest(RunConfiguration):
    experiment_id: str = Field(min_length=1)


class SubmitRunRequest(BaseModel):
    approval_id: str = Field(min_length=1)


class ApprovalDecisionRequest(BaseModel):
    approved: bool
    reason: Optional[str] = Field(default=None, max_length=2000)


class StopRunRequest(BaseModel):
    reason: str = Field(default="Stopped by user.", min_length=1, max_length=2000)
    approval_id: Optional[str] = None


class CompareRunsRequest(BaseModel):
    run_ids: List[str] = Field(min_length=2, max_length=20)
    metric: str = Field(default="val_loss", min_length=1, max_length=64)


class DiagnoseRunRequest(BaseModel):
    run_id: str = Field(min_length=1)


class GenerateReportRequest(BaseModel):
    run_ids: List[str] = Field(min_length=1, max_length=20)
    title: Optional[str] = Field(default=None, max_length=200)


class AnalyzeCodeRequest(BaseModel):
    project_id: str = Field(min_length=1)
    relative_path: str = Field(min_length=1)


class ProposePatchRequest(BaseModel):
    project_id: str = Field(min_length=1)
    relative_path: str = Field(min_length=1)
    proposed_content: str
    reason: str = Field(min_length=1, max_length=10000)
    expected_sha256: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class PatchActionRequest(BaseModel):
    approval_id: Optional[str] = None


class ValidatePatchRequest(BaseModel):
    syntax_check: bool = True


class TestPatchRequest(BaseModel):
    command_args: List[str] = Field(default_factory=list, max_length=64)
    timeout_seconds: Optional[int] = Field(default=None, ge=1, le=120)


class SmokePatchRequest(BaseModel):
    timeout_seconds: Optional[int] = Field(default=None, ge=1, le=120)
    python_path: str = Field(min_length=1)
    train_entry: str = Field(min_length=1)
    command_args: List[str] = Field(default_factory=list, max_length=256)
    environment: Dict[str, str] = Field(default_factory=dict)


class InspectEnvironmentRequest(BaseModel):
    python_path: Optional[str] = Field(default=None, min_length=1)
    gpu_index: Optional[int] = Field(default=None, ge=0)
    timeout_seconds: float = Field(default=5.0, gt=0, le=30)
