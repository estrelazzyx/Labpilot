from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ..errors import error_response
from ..schemas import HealthResponse


router = APIRouter()


@router.get("/health", tags=["system"], response_model=HealthResponse)
def health(request: Request) -> JSONResponse:
    database = request.app.state.database
    try:
        database.check()
    except Exception:
        return error_response(
            "DATABASE_UNAVAILABLE",
            "The SQLite database is unavailable.",
            503,
            {"database_path": str(database.path)},
            "Check that LABPILOT_STATE_DIR is writable and the database file is valid.",
        )
    return JSONResponse(
        content={
            "status": "ok",
            "database": "ok",
            "database_path": str(database.path),
        }
    )
