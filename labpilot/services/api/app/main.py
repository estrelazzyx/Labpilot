from contextlib import asynccontextmanager
import hmac
from typing import AsyncIterator, Optional

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .config import Settings
from .database import Database
from .errors import register_error_handlers
from .routes.analysis import router as analysis_router
from .routes.approvals import router as approvals_router
from .routes.environment import router as environment_router
from .routes.experiments import router as experiments_router
from .routes.health import router as health_router
from .routes.patches import router as patches_router
from .routes.patch_batches import router as patch_batches_router
from .patch_batches import recover_patch_batches
from .routes.projects import router as projects_router
from .routes.reports import router as reports_router
from .routes.runs import router as runs_router
from .runs import recover_queued_runs
from .worker import recover_orphaned_runs


CLIENT_HEADER = "x-labpilot-client"
CLIENT_HEADER_VALUE = "pi-extension"
PUBLIC_PATHS = {"/health", "/api/v1/health"}


def _host_name(host_header: str) -> str:
    value = host_header.strip().lower()
    if value.startswith("["):
        return value.split("]", 1)[0][1:]
    return value.rsplit(":", 1)[0]


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    resolved_settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if not resolved_settings.api_token:
            raise RuntimeError("LABPILOT_API_TOKEN must be configured")
        resolved_settings.create_state_dir()
        database = Database(resolved_settings.database_path)
        database.initialize()
        recover_patch_batches(database, resolved_settings)
        recover_orphaned_runs(database)
        recover_queued_runs(database, resolved_settings)
        app.state.settings = resolved_settings
        app.state.database = database
        yield

    app = FastAPI(
        title="LabPilot API",
        version="0.1.0",
        description="Local deep-learning experiment control service.",
        lifespan=lifespan,
    )
    register_error_handlers(app)

    @app.middleware("http")
    async def local_origin_guard(request: Request, call_next):
        host = _host_name(request.headers.get("host", ""))
        if host not in resolved_settings.allowed_hosts:
            return JSONResponse(
                status_code=403,
                content={
                    "error_code": "HOST_NOT_ALLOWED",
                    "message": "The request Host is not the local LabPilot API.",
                    "details": {},
                    "suggestion": "Use http://127.0.0.1:8080 and keep the API loopback-only.",
                },
            )
        if request.url.path not in PUBLIC_PATHS:
            authorization = request.headers.get("authorization", "")
            prefix = "Bearer "
            supplied = authorization[len(prefix) :] if authorization.startswith(prefix) else ""
            configured = resolved_settings.api_token or ""
            if not configured or not supplied or not hmac.compare_digest(supplied, configured):
                return JSONResponse(
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                    content={
                        "error_code": "API_AUTH_REQUIRED",
                        "message": "A valid LabPilot API bearer token is required.",
                        "details": {},
                        "suggestion": "Configure LABPILOT_API_TOKEN for the local API client.",
                    },
                )
        return await call_next(request)

    app.include_router(health_router)
    app.include_router(health_router, prefix="/api/v1")
    for router in (
        projects_router,
        environment_router,
        experiments_router,
        approvals_router,
        runs_router,
        analysis_router,
        reports_router,
        patches_router,
        patch_batches_router,
    ):
        app.include_router(router)
        app.include_router(router, prefix="/api/v1")
    return app


app = create_app()


def run() -> None:
    uvicorn.run("app.main:app", host="127.0.0.1", port=8080, reload=False)
