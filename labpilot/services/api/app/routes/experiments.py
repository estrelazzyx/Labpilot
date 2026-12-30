from fastapi import APIRouter, Request

from ..experiments import (
    canonical_json,
    config_digest,
    consume_approval,
    create_experiment,
    get_experiment,
    request_approval,
    resolve_project,
    validate_experiment,
)
from ..runs import create_run_draft, get_run
from ..schemas import (
    CreateExperimentRequest,
    CreateRunRequest,
    DeleteExperimentRequest,
    RunConfiguration,
    UpdateExperimentRequest,
)


router = APIRouter(prefix="/experiments", tags=["experiments"])


@router.post("")
def create(request: Request, payload: CreateExperimentRequest) -> dict:
    database = request.app.state.database
    settings = request.app.state.settings
    resolve_project(database, settings, payload.project_id)
    return create_experiment(
        database,
        payload.project_id,
        payload.name,
        payload.objective,
        payload.config,
    )


@router.get("")
def list_experiments(request: Request, project_id: str = "") -> list:
    database = request.app.state.database
    if project_id:
        resolve_project(database, request.app.state.settings, project_id)
        rows = database.fetch_all(
            "SELECT id FROM experiments WHERE project_id = ? ORDER BY created_at, id",
            (project_id,),
        )
    else:
        rows = database.fetch_all("SELECT id FROM experiments ORDER BY created_at, id")
    return [get_experiment(database, str(row["id"])) for row in rows]


@router.get("/{experiment_id}")
def get(request: Request, experiment_id: str) -> dict:
    return get_experiment(request.app.state.database, experiment_id)


@router.patch("/{experiment_id}")
def update(
    request: Request,
    experiment_id: str,
    payload: UpdateExperimentRequest,
) -> dict:
    database = request.app.state.database
    experiment = get_experiment(database, experiment_id)
    requested = payload.model_dump(exclude={"approval_id"}, exclude_none=True)
    if not requested:
        return experiment
    updated = {
        "name": requested.get("name", experiment["name"]),
        "objective": requested.get("objective", experiment["objective"]),
        "config": requested.get("config", experiment["config"]),
    }
    digest = config_digest({"experiment_id": experiment_id, "updated": updated})
    if payload.approval_id is None:
        approval = request_approval(
            database,
            request.app.state.settings,
            "overwrite_experiment",
            experiment_id,
            digest,
        )
        return {"experiment": experiment, "proposed": updated, "approval": approval}
    with database.transaction() as connection:
        consume_approval(
            connection,
            payload.approval_id,
            "overwrite_experiment",
            experiment_id,
            digest,
        )
        connection.execute(
            """
            UPDATE experiments SET name = ?, objective = ?, config_json = ?,
                status = 'DRAFT', validation_digest = NULL,
                updated_at = CURRENT_TIMESTAMP WHERE id = ?
            """,
            (
                updated["name"],
                updated["objective"],
                canonical_json(updated["config"]),
                experiment_id,
            ),
        )
    return get_experiment(database, experiment_id)


@router.post("/{experiment_id}/delete")
def delete(
    request: Request,
    experiment_id: str,
    payload: DeleteExperimentRequest,
) -> dict:
    database = request.app.state.database
    experiment = get_experiment(database, experiment_id)
    digest = config_digest({"experiment_id": experiment_id, "reason": payload.reason})
    if payload.approval_id is None:
        approval = request_approval(
            database,
            request.app.state.settings,
            "delete_experiment",
            experiment_id,
            digest,
        )
        return {"experiment": experiment, "approval": approval}
    with database.transaction() as connection:
        consume_approval(
            connection,
            payload.approval_id,
            "delete_experiment",
            experiment_id,
            digest,
        )
        connection.execute(
            "UPDATE experiments SET status = 'ARCHIVED', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (experiment_id,),
        )
        connection.execute(
            "INSERT INTO events (run_id, event_type, payload_json) VALUES (NULL, ?, ?)",
            (
                "EXPERIMENT_ARCHIVED",
                canonical_json({"experiment_id": experiment_id, "reason": payload.reason}),
            ),
        )
    return get_experiment(database, experiment_id)


@router.get("/{experiment_id}/runs")
def list_runs(request: Request, experiment_id: str) -> list:
    database = request.app.state.database
    get_experiment(database, experiment_id)
    rows = database.fetch_all(
        "SELECT id FROM runs WHERE experiment_id = ? ORDER BY created_at, id",
        (experiment_id,),
    )
    return [get_run(database, str(row["id"])) for row in rows]


@router.post("/{experiment_id}/validate")
def validate(request: Request, experiment_id: str, payload: RunConfiguration) -> dict:
    return validate_experiment(
        request.app.state.database,
        request.app.state.settings,
        experiment_id,
        payload.model_dump(),
    )


@router.post("/{experiment_id}/runs")
def create_run(request: Request, experiment_id: str, payload: RunConfiguration) -> dict:
    return create_run_draft(
        request.app.state.database,
        request.app.state.settings,
        experiment_id,
        payload.model_dump(),
    )


@router.post("/runs")
def create_run_compat(request: Request, payload: CreateRunRequest) -> dict:
    return create_run_draft(
        request.app.state.database,
        request.app.state.settings,
        payload.experiment_id,
        payload.model_dump(exclude={"experiment_id"}),
    )
