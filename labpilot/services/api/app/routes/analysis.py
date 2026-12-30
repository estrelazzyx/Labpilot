from pathlib import Path

from fastapi import APIRouter, Request

from ..analysis import compare_runs as compare_run_facts
from ..analysis import diagnose_training_log
from ..errors import ApiError
from ..runs import get_run
from ..schemas import CompareRunsRequest, DiagnoseRunRequest


router = APIRouter(prefix="/analysis", tags=["analysis"])


def _read_log(path_value: object, max_bytes: int) -> str:
    path = Path(str(path_value))
    try:
        with path.open("rb") as stream:
            data = stream.read(max_bytes + 1)
    except FileNotFoundError:
        return ""
    if len(data) > max_bytes:
        data = data[:max_bytes]
    return data.decode("utf-8", errors="replace")


@router.post("/compare")
def compare(request: Request, payload: CompareRunsRequest) -> dict:
    database = request.app.state.database
    run_facts = []
    for run_id in payload.run_ids:
        run = get_run(database, run_id)
        stdout = _read_log(run["stdout_path"], request.app.state.settings.max_output_bytes)
        stored_metrics = database.fetch_all(
            "SELECT * FROM metrics WHERE run_id = ? ORDER BY id", (run_id,)
        )
        parsed_lines = [
            {
                "line_number": metric["raw_line_number"],
                "timestamp": metric["recorded_at"],
                "raw_line": "",
                "metrics": {
                    key: metric[key]
                    for key in (
                        "epoch",
                        "step",
                        "train_loss",
                        "val_loss",
                        "accuracy",
                        "precision",
                        "recall",
                        "f1",
                        "learning_rate",
                        "gpu_memory_mb",
                    )
                    if metric[key] is not None
                },
            }
            for metric in stored_metrics
        ]
        run_facts.append(
            {
                "run_id": run_id,
                "status": run["status"],
                "log": stdout,
                "parsed_lines": parsed_lines,
                "metadata": run["metadata"],
            }
        )
    try:
        return compare_run_facts(run_facts, payload.metric)
    except ValueError as error:
        raise ApiError(
            "COMPARISON_INVALID",
            str(error),
            422,
            {"metric": payload.metric, "run_ids": payload.run_ids},
        ) from error


@router.post("/diagnose")
def diagnose(request: Request, payload: DiagnoseRunRequest) -> dict:
    run = get_run(request.app.state.database, payload.run_id)
    max_bytes = request.app.state.settings.max_output_bytes
    stdout = _read_log(run["stdout_path"], max_bytes)
    stderr = _read_log(run["stderr_path"], max_bytes)
    diagnostics = diagnose_training_log("{}\n{}".format(stdout, stderr))
    if run["error_type"] and not any(
        item["error_type"] == str(run["error_type"]).lower()
        for item in diagnostics
    ):
        diagnostics.insert(
            0,
            {
                "error_type": str(run["error_type"]).lower(),
                "confidence": 1.0,
                "evidence": [
                    {
                        "line_number": None,
                        "timestamp": run["end_time"],
                        "raw_line": run["error_message"] or "",
                    }
                ],
                "suggestions": ["Inspect the run logs and recorded process state."],
            },
        )
    return {
        "run_id": payload.run_id,
        "status": run["status"],
        "diagnostics": diagnostics,
    }
