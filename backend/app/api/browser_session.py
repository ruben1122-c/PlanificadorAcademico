import os

from fastapi import HTTPException, Request

SESSION_COOKIE = "planificador_session"
SESSION_PATH = "/api/v1"


def get_allowed_origins() -> list[str]:
    origins = os.getenv("FRONTEND_ORIGIN", "http://localhost:5173")
    return [origin.strip().rstrip("/") for origin in origins.split(",") if origin.strip()] or [
        "http://localhost:5173"
    ]


def require_browser_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin not in {*get_allowed_origins(), str(request.base_url).rstrip("/")}:
        raise HTTPException(status_code=403, detail="Origen de la solicitud no autorizado.")


def secure_session_cookie(request: Request) -> bool:
    return request.url.scheme == "https" or request.url.hostname not in {"localhost", "127.0.0.1", "::1"}
