from uuid import UUID

from fastapi import APIRouter, Depends, Response, status

from app.api.dependencies import get_course_service, get_current_user, get_document_service
from app.api.schemas import (
    CourseCreateRequest,
    CourseResponse,
    SyllabusStatusResponse,
    UploadReservationRequest,
    UploadReservationResponse,
)
from app.application.course_service import CourseService
from app.application.document_service import DocumentService
from app.domain.models import AuthenticatedUser

router = APIRouter(prefix="/courses", tags=["courses"])


@router.delete("/{course_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_course(
    course_id: UUID,
    current_user: AuthenticatedUser = Depends(get_current_user),
    course_service: CourseService = Depends(get_course_service),
) -> Response:
    course_service.delete_course(course_id, current_user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "",
    response_model=CourseResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_course(
    payload: CourseCreateRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    course_service: CourseService = Depends(get_course_service),
) -> CourseResponse:
    """Create a new course owned by the authenticated user."""
    course = course_service.create_course(
        owner_id=current_user.id,
        code=payload.code,
        name=payload.name,
        term=payload.term,
        credits=payload.credits,
        description=payload.description,
    )
    return CourseResponse.model_validate(course)


@router.get("", response_model=list[CourseResponse])
def list_courses(
    current_user: AuthenticatedUser = Depends(get_current_user),
    course_service: CourseService = Depends(get_course_service),
) -> list[CourseResponse]:
    """List all courses owned by the authenticated user."""
    courses = course_service.list_courses(owner_id=current_user.id)
    return [CourseResponse.model_validate(course) for course in courses]


@router.get("/{course_id}", response_model=CourseResponse)
def get_course(
    course_id: UUID,
    current_user: AuthenticatedUser = Depends(get_current_user),
    course_service: CourseService = Depends(get_course_service),
) -> CourseResponse:
    """Retrieve a single course by ID if owned by the authenticated user."""
    course = course_service.get_course(
        course_id=course_id,
        owner_id=current_user.id,
    )
    return CourseResponse.model_validate(course)


@router.post(
    "/{course_id}/upload-reservations",
    response_model=UploadReservationResponse,
    status_code=status.HTTP_201_CREATED,
)
def reserve_upload(
    course_id: UUID,
    payload: UploadReservationRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    document_service: DocumentService = Depends(get_document_service),
) -> UploadReservationResponse:
    upload = document_service.reserve_upload(current_user.id, course_id, payload.filename)
    return UploadReservationResponse.model_validate(upload)


@router.get("/{course_id}/syllabus-status", response_model=SyllabusStatusResponse)
def get_syllabus_status(
    course_id: UUID,
    current_user: AuthenticatedUser = Depends(get_current_user),
    document_service: DocumentService = Depends(get_document_service),
) -> SyllabusStatusResponse:
    syllabus = document_service.get_syllabus_status(current_user.id, course_id)
    return SyllabusStatusResponse.model_validate(syllabus)


@router.put("/{course_id}/active-syllabus/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
def select_active_syllabus(
    course_id: UUID,
    document_id: UUID,
    current_user: AuthenticatedUser = Depends(get_current_user),
    document_service: DocumentService = Depends(get_document_service),
) -> Response:
    document_service.select_active_syllabus(current_user.id, course_id, document_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
