from fastapi import APIRouter, Query, Request

from ..context import build_context_summary
from ..database import Database
from ..experiments import get_experiment
from ..runs import (
    execute_stop,
    get_run,
    list_run_events,
    list_run_metrics,
    stop_run,
    submit_run,
    tail_logs,
)
from ..schemas import StopRunRequest, SubmitRunRequest


router = APIRouter(prefix="/runs", tags=["runs"])


def _artifacts(database: Database, run_id: str) -> list:
    get_run(database, run_id)
    return database.fetch_all(
        "SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at, id",
        (run_id,),
    )


@router.post("/{run_id}/submit")
def submit(request: Request, run_id: str, payload: SubmitRunRequest) -> dict:
    return submit_run(
        request.app.state.database,
        request.app.state.settings,
        run_id,
        payload.approval_id,
    )


@router.get("/{run_id}")
def status(request: Request, run_id: str) -> dict:
    database = request.app.state.database
    run = get_run(database, run_id)
    run["metrics"] = list_run_metrics(database, run_id)[-100:]
    run["artifacts"] = _artifacts(database, run_id)
    return run


@router.get("/{run_id}/logs")
def logs(
    request: Request,
    run_id: str,
    lines: int = Query(default=200, ge=1, le=2000),
) -> dict:
    return tail_logs(request.app.state.database, run_id, lines)


@router.get("/{run_id}/events")
def events(request: Request, run_id: str) -> list:
    get_run(request.app.state.database, run_id)
    return list_run_events(request.app.state.database, run_id)


@router.get("/{run_id}/artifacts")
def artifacts(request: Request, run_id: str) -> list:
    return _artifacts(request.app.state.database, run_id)


@router.get("/{run_id}/context")
def context(request: Request, run_id: str) -> dict:
    database = request.app.state.database
    run = get_run(database, run_id)
    experiment = get_experiment(database, str(run["experiment_id"]))
    project = database.get_project(str(experiment["project_id"])) or {}
    metrics = list_run_metrics(database, run_id)
    bounded_run = dict(run)
    bounded_run["metrics"] = metrics[-12:]
    return build_context_summary(project, experiment, bounded_run)


@router.post("/{run_id}/stop")
def stop(request: Request, run_id: str, payload: StopRunRequest) -> dict:
    if payload.approval_id is None:
        return stop_run(
            request.app.state.database,
            request.app.state.settings,
            run_id,
            payload.reason,
        )
    return execute_stop(
        request.app.state.database,
        run_id,
        payload.approval_id,
        payload.reason,
    )
