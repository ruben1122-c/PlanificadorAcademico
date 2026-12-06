from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.dependencies import get_access_repository, get_current_user, require_approved
from app.domain.models import AuthenticatedUser
from app.infrastructure.access_repository import PostgresAccessRepository

router = APIRouter(prefix="/admin", tags=["administration"])


class ReviewRequest(BaseModel):
    status: Literal["approved", "rejected"]


def require_admin(user: AuthenticatedUser = Depends(get_current_user),
                  repository: PostgresAccessRepository = Depends(get_access_repository)):
    if require_approved(user, repository) != "admin":
        raise HTTPException(status_code=403, detail="Solo un administrador puede gestionar solicitudes.")
    return user


@router.get("/requests")
def pending_requests(user: AuthenticatedUser = Depends(require_admin),
                     repository: PostgresAccessRepository = Depends(get_access_repository)):
    return repository.pending()


@router.patch("/requests/{user_id}")
def review_request(user_id: UUID, payload: ReviewRequest,
                   user: AuthenticatedUser = Depends(require_admin),
                   repository: PostgresAccessRepository = Depends(get_access_repository)):
    if not repository.review(user_id, user.id, payload.status):
        raise HTTPException(status_code=409, detail="La solicitud ya no está pendiente.")
    return {"status": payload.status}
