import logging
import os

from fastapi import APIRouter, Depends, Request, Response

from app.api.browser_session import (
    SESSION_COOKIE, SESSION_PATH, get_allowed_origins, require_browser_origin, secure_session_cookie,
)

from app.api.dependencies import get_access_repository, get_auth_service, get_current_user, require_approved
from app.infrastructure.access_repository import PostgresAccessRepository
from app.api.schemas import LoginRequest, LoginResponse, RegistrationRequest, UserResponse
from app.application.auth_service import AuthService
from app.domain.models import AuthenticatedUser
from app.domain.exceptions import DomainError

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)


@router.post("/login", response_model=LoginResponse)
def login(
    payload: LoginRequest,
    response: Response,
    auth_service: AuthService = Depends(get_auth_service),
    access_repository: PostgresAccessRepository = Depends(get_access_repository),
) -> LoginResponse:
    """Authenticate a user via Supabase Auth and return session tokens."""
    session = auth_service.login(email=payload.email, password=payload.password)
    require_approved(session.user, access_repository)
    response.headers["Cache-Control"] = "no-store"
    return LoginResponse.model_validate(session)


@router.post("/register", status_code=204)
def register(
    payload: RegistrationRequest,
    request: Request,
    auth_service: AuthService = Depends(get_auth_service),
) -> Response:
    require_browser_origin(request)
    redirect_url = os.getenv("AUTH_CONFIRM_REDIRECT_URL") or (
        f"{get_allowed_origins()[0]}/iniciar-sesion"
    )
    auth_service.register(payload.email, payload.password.get_secret_value(), redirect_url)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get("/me", response_model=UserResponse)
def read_current_user(
    response: Response,
    current_user: AuthenticatedUser = Depends(get_current_user),
    access_repository: PostgresAccessRepository = Depends(get_access_repository),
) -> UserResponse:
    """Return the authenticated user verified against Supabase Auth."""
    response.headers["Cache-Control"] = "no-store"
    return UserResponse(id=current_user.id, email=current_user.email, role=require_approved(current_user, access_repository))


@router.post("/session", response_model=UserResponse)
def start_browser_session(
    payload: LoginRequest,
    request: Request,
    response: Response,
    auth_service: AuthService = Depends(get_auth_service),
    access_repository: PostgresAccessRepository = Depends(get_access_repository),
) -> UserResponse:
    require_browser_origin(request)
    session = auth_service.login(email=payload.email, password=payload.password)
    role = require_approved(session.user, access_repository)
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(
        SESSION_COOKIE, session.access_token,
        max_age=session.expires_in, path=SESSION_PATH, httponly=True,
        secure=secure_session_cookie(request), samesite="lax",
    )
    return UserResponse(id=session.user.id, email=session.user.email, role=role)


@router.delete("/session", status_code=204)
def end_browser_session(
    request: Request,
    auth_service: AuthService = Depends(get_auth_service),
) -> Response:
    require_browser_origin(request)
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        try:
            auth_service.logout(token)
        except DomainError:
            logger.warning("Supabase Auth no pudo revocar la sesión al cerrar.")
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    response.delete_cookie(
        SESSION_COOKIE, path=SESSION_PATH, httponly=True,
        secure=secure_session_cookie(request), samesite="lax",
    )
    return response
