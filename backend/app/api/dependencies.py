from fastapi import Depends, Request, HTTPException
from app.api.browser_session import SESSION_COOKIE, require_browser_origin
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.application.auth_service import AuthService
from app.application.course_service import CourseService
from app.application.document_service import DocumentService
from app.application.extraction_service import ExtractionService
from app.application.planning_service import PlanningService
from app.domain.exceptions import AuthenticationError
from app.domain.models import AuthenticatedUser
from app.infrastructure.config import (
    get_database_url,
    get_llm_config,
    get_openai_config,
    get_supabase_config,
    get_supabase_storage_config,
    get_worker_config,
)
from app.infrastructure.course_repository import PostgresCourseRepository
from app.infrastructure.access_repository import PostgresAccessRepository
from app.infrastructure.document_repository import PostgresDocumentRepository
from app.infrastructure.extraction_repository import PostgresExtractionRepository
from app.infrastructure.groq_principal import GroqPrincipal
from app.infrastructure.pdf_validation import validate_syllabus_pdf
from app.infrastructure.planning_repository import PostgresPlanningRepository
from app.infrastructure.study_planning_graph import StudyPlanningPipeline
from app.infrastructure.supabase_auth import SupabaseAuthGateway
from app.infrastructure.supabase_storage import SupabaseStorageGateway
from app.infrastructure.syllabus_extraction_graph import SyllabusExtractionPipeline

_bearer_scheme = HTTPBearer(auto_error=False)


def get_access_repository() -> PostgresAccessRepository:
    return PostgresAccessRepository(get_database_url())


def require_approved(user: AuthenticatedUser, repository: PostgresAccessRepository) -> str:
    access = repository.get(user.id)
    if not access or access["status"] != "approved":
        if access and access["status"] == "rejected":
            message = "Tu solicitud fue rechazada. Contacta al administrador."
        elif user.email_confirmed:
            message = "Tu correo está confirmado. Tu cuenta está pendiente de aprobación por un administrador."
        else:
            message = "Tu cuenta está pendiente de aprobación por un administrador."
        raise HTTPException(status_code=403, detail=message)
    return access["role"]


def get_auth_service() -> AuthService:
    """Build AuthService wired to SupabaseAuthGateway."""
    config = get_supabase_config()
    gateway = SupabaseAuthGateway(
        supabase_url=config.url,
        publishable_key=config.publishable_key,
    )
    return AuthService(auth_gateway=gateway)


def get_course_service() -> CourseService:
    """Build CourseService wired to PostgresCourseRepository."""
    database_url = get_database_url()
    repository = PostgresCourseRepository(database_url=database_url)
    return CourseService(course_repository=repository)


def get_document_service() -> DocumentService:
    """Build DocumentService wired to Postgres and private Supabase Storage."""
    database_url = get_database_url()
    storage_config = get_supabase_storage_config()
    return DocumentService(
        course_repository=PostgresCourseRepository(database_url=database_url),
        document_repository=PostgresDocumentRepository(database_url=database_url),
        storage_gateway=SupabaseStorageGateway(
            supabase_url=storage_config.url,
            service_role_key=storage_config.service_role_key,
        ),
        storage_bucket=storage_config.bucket,
        pdf_validator=validate_syllabus_pdf,
    )


def get_extraction_service() -> ExtractionService:
    """Build ExtractionService wired to Postgres, Storage, and the configured LLM."""
    database_url = get_database_url()
    storage_config = get_supabase_storage_config()
    llm_config = get_llm_config()
    worker_config = get_worker_config()
    pipeline = SyllabusExtractionPipeline(
        groq_api_key=llm_config.api_key,
        model_name=llm_config.model,
        job_timeout_seconds=worker_config.job_timeout_seconds,
        provider=llm_config.provider,
        fallback=get_openai_config() if llm_config.provider == "groq" else None,
    )
    return ExtractionService(
        course_repository=PostgresCourseRepository(database_url=database_url),
        document_repository=PostgresDocumentRepository(database_url=database_url),
        extraction_repository=PostgresExtractionRepository(database_url=database_url),
        storage_gateway=SupabaseStorageGateway(
            supabase_url=storage_config.url,
            service_role_key=storage_config.service_role_key,
        ),
        pipeline=pipeline,
        principal=GroqPrincipal(
            llm_config.api_key, llm_config.model, provider=llm_config.provider
        ),
        model_name=llm_config.model,
        pdf_validator=validate_syllabus_pdf,
    )


def get_planning_service() -> PlanningService:
    """Build PlanningService wired to PostgresPlanningRepository and the configured LLM."""
    database_url = get_database_url()
    llm_config = get_llm_config()
    pipeline = StudyPlanningPipeline(
        groq_api_key=llm_config.api_key,
        model_name=llm_config.model,
        provider=llm_config.provider,
        fallback=get_openai_config() if llm_config.provider == "groq" else None,
    )
    return PlanningService(
        planning_repository=PostgresPlanningRepository(database_url=database_url),
        course_repository=PostgresCourseRepository(database_url=database_url),
        pipeline=pipeline,
        principal=GroqPrincipal(
            llm_config.api_key, llm_config.model, provider=llm_config.provider
        ),
        model_name=llm_config.model,
    )


def require_bearer_token(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
) -> str:
    if credentials is not None and credentials.scheme.lower() == "bearer":
        return credentials.credentials
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise AuthenticationError("Inicia sesión para continuar.")
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        require_browser_origin(request)
    return token


def get_current_user(
    token: str = Depends(require_bearer_token),
    auth_service: AuthService = Depends(get_auth_service),
    access_repository: PostgresAccessRepository = Depends(get_access_repository),
) -> AuthenticatedUser:
    user = auth_service.get_current_user(token)
    require_approved(user, access_repository)
    return user
