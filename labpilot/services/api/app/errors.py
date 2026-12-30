import logging
from typing import Any, Dict, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


logger = logging.getLogger(__name__)


class ApiError(Exception):
    def __init__(
        self,
        error_code: str,
        message: str,
        status_code: int = 400,
        details: Optional[Dict[str, Any]] = None,
        suggestion: Optional[str] = None,
        commit_transaction: bool = False,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.status_code = status_code
        self.details = details or {}
        self.suggestion = suggestion
        self.commit_transaction = commit_transaction


def error_response(
    error_code: str,
    message: str,
    status_code: int,
    details: Optional[Dict[str, Any]] = None,
    suggestion: Optional[str] = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={
            "error_code": error_code,
            "message": message,
            "details": details or {},
            "suggestion": suggestion,
        },
    )


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(_request: Request, error: ApiError) -> JSONResponse:
        return error_response(
            error.error_code,
            error.message,
            error.status_code,
            error.details,
            error.suggestion,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request, error: RequestValidationError
    ) -> JSONResponse:
        return error_response(
            "INVALID_REQUEST",
            "Request validation failed.",
            422,
            {"errors": error.errors()},
            "Check the request fields and value types.",
        )

    @app.exception_handler(404)
    async def handle_not_found(_request: Request, _error: Exception) -> JSONResponse:
        return error_response(
            "NOT_FOUND",
            "The requested resource was not found.",
            404,
            suggestion="Check the request path and resource identifier.",
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(
        _request: Request, error: Exception
    ) -> JSONResponse:
        logger.exception("Unhandled API error", exc_info=error)
        return error_response(
            "INTERNAL_ERROR",
            "An internal error occurred.",
            500,
            suggestion="Check the API logs for the request failure.",
        )
