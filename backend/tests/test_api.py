import unittest
from unittest.mock import MagicMock, patch
from datetime import datetime, timezone
from decimal import Decimal
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app.api.dependencies import get_auth_service, get_course_service, get_planning_service
from app.application.auth_service import AuthService
from app.application.course_service import CourseService
from app.application.planning_service import PlanningService
from app.domain.models import AuthenticatedUser, AuthSession, Course
from app.infrastructure.supabase_auth import SupabaseAuthGateway
from app.main import app


class CourseAccessTest(unittest.TestCase):
    def test_course_api_accepts_and_returns_decimal_credits(self):
        user = AuthenticatedUser(uuid4(), "student@example.com")
        now = datetime.now(timezone.utc)
        repository = MagicMock()

        class Auth:
            def get_current_user(self, token):
                return user

        def create(**kwargs):
            return Course(uuid4(), user.id, kwargs["code"], kwargs["name"], kwargs["term"],
                          kwargs["credits"], None, now, now)

        repository.create.side_effect = create
        repository.list_by_owner.return_value = [
            Course(uuid4(), user.id, "IF0704", "Base de Datos II", "2026-2",
                   Decimal("2.5"), None, now, now)
        ]
        app.dependency_overrides[get_auth_service] = Auth
        app.dependency_overrides[get_course_service] = lambda: CourseService(repository)
        self.addCleanup(app.dependency_overrides.clear)
        headers = {"Authorization": "Bearer test-token"}
        with TestClient(app) as client:
            response = client.post("/api/v1/courses", headers=headers, json={
                "code": "IF0701", "name": "Simulación de Sistemas", "term": "2026-2", "credits": 3.5,
            })
            self.assertEqual(response.status_code, 201)
            self.assertEqual(response.json()["credits"], 3.5)
            self.assertEqual(client.get("/api/v1/courses", headers=headers).json()[0]["credits"], 2.5)
            invalid = client.post("/api/v1/courses", headers=headers, json={
                "code": "X", "name": "Curso", "credits": 3.55,
            })
            self.assertEqual(invalid.status_code, 422)
        repository.create.assert_called_once()

    def test_planning_endpoint_rejects_run_without_availability_before_enqueue(self):
        user = AuthenticatedUser(uuid4(), "student@example.com")
        course_id = uuid4()
        course = Course(course_id, user.id, "CS101", "Arquitectura", None, None, None,
                        datetime.now(timezone.utc), datetime.now(timezone.utc))

        class Auth:
            def get_current_user(self, token):
                return user

        planning_repository = MagicMock()
        planning_repository.list_availability_for_owner.return_value = []
        course_repository = MagicMock()
        course_repository.get_by_id_for_owner.return_value = course
        service = PlanningService(planning_repository, course_repository, None, "test-model")
        app.dependency_overrides[get_auth_service] = Auth
        app.dependency_overrides[get_planning_service] = lambda: service
        self.addCleanup(app.dependency_overrides.clear)

        with TestClient(app) as client:
            response = client.post(
                "/api/v1/planning-runs",
                headers={"Authorization": "Bearer test-token"},
                json={
                    "course_id": str(course_id),
                    "horizon_start": "2026-12-07T00:00:00-05:00",
                    "horizon_end": "2026-12-14T00:00:00-05:00",
                },
            )

        self.assertEqual(response.status_code, 422)
        self.assertIn("disponibilidad dentro del período", response.json()["detail"])
        planning_repository.create_planning_execution.assert_not_called()

    def test_browser_session_is_http_only_and_rejects_cross_origin_writes(self):
        user = AuthenticatedUser(uuid4(), "student@example.com")
        revoked = []

        class Auth:
            def login(self, **kwargs):
                return AuthSession("test-access", "bearer", 300, "test-refresh", user)

            def get_current_user(self, token):
                assert token == "test-access"
                return user

            def logout(self, token):
                revoked.append(token)

        app.dependency_overrides[get_auth_service] = Auth
        try:
            with TestClient(app, base_url="https://planner.example.com") as client:
                credentials = {"email": user.email, "password": "example-password"}
                session_url = "/api/v1/auth/session"
                foreign = {"Origin": "https://other.example.com"}
                allowed = {"Origin": "https://planner.example.com"}
                self.assertEqual(client.post(session_url, json=credentials, headers=foreign).status_code, 403)
                response = client.post(session_url, json=credentials, headers=allowed)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["email"], user.email)
                self.assertNotIn("access_token", response.json())
                self.assertNotIn("refresh_token", response.json())
                for flag in ("HttpOnly", "Secure", "SameSite=lax"):
                    self.assertIn(flag, response.headers["set-cookie"])
                self.assertEqual(client.get("/api/v1/auth/me").status_code, 200)
                self.assertEqual(client.delete(session_url, headers=foreign).status_code, 403)
                self.assertEqual(client.delete(session_url, headers=allowed).status_code, 204)
                self.assertEqual(revoked, ["test-access"])
                self.assertEqual(client.get("/api/v1/auth/me").status_code, 401)
        finally:
            app.dependency_overrides.clear()

    def test_registration_calls_provider_without_creating_browser_session(self):
        gateway = SupabaseAuthGateway("https://auth.example.com", "publishable")
        service = AuthService(gateway)
        app.dependency_overrides[get_auth_service] = lambda: service
        self.addCleanup(app.dependency_overrides.pop, get_auth_service)
        credentials = {"email": "student@example.com", "password": "strong-example"}
        url = "/api/v1/auth/register"
        origin = {"Origin": "http://localhost:5173"}
        redirect = "https://planner.example.com/iniciar-sesion"

        with (
            TestClient(app) as client,
            patch.dict("os.environ", {"FRONTEND_ORIGIN": origin["Origin"], "AUTH_CONFIRM_REDIRECT_URL": redirect}),
            patch("app.infrastructure.supabase_auth.httpx.Client.post") as send,
        ):
            self.assertEqual(client.post(url, json=credentials, headers={"Origin": "https://other.example.com"}).status_code, 403)
            self.assertEqual(client.post(url, json={**credentials, "password": "short"}, headers=origin).status_code, 422)
            send.assert_not_called()
            send.return_value = httpx.Response(200, json={"id": str(uuid4())})
            response = client.post(url, json=credentials, headers=origin)
            self.assertEqual(response.status_code, 204)
            self.assertNotIn("set-cookie", response.headers)
            send.assert_called_once_with(
                "https://auth.example.com/auth/v1/signup",
                params={"redirect_to": redirect},
                headers={"apikey": "publishable", "Content-Type": "application/json"},
                json=credentials,
            )

            send.return_value = httpx.Response(422, json={"error_code": "user_already_exists"})
            self.assertEqual(client.post(url, json=credentials, headers=origin).status_code, 204)
            send.return_value = httpx.Response(429, json={"error_code": "over_email_send_rate_limit"})
            self.assertEqual(client.post(url, json=credentials, headers=origin).status_code, 429)
            send.return_value = httpx.Response(400, json={"error_code": "email_not_confirmed"})
            response = client.post("/api/v1/auth/session", json=credentials, headers=origin)
            self.assertEqual(response.status_code, 401)
            self.assertNotIn("set-cookie", response.headers)

    def test_cross_account_course_returns_404(self):
        alice, bob, course_id = uuid4(), uuid4(), uuid4()
        now = datetime.now(timezone.utc)
        course = Course(course_id, alice, "ARQ", "Arquitectura", None, None, None, now, now)

        class Auth:
            def get_current_user(self, token):
                return AuthenticatedUser(id={"alice": alice, "bob": bob}[token], email=f"{token}@example.com")

        class CourseRepository:
            def get_by_id_for_owner(self, course_id, owner_id):
                return course if (course.id, course.owner_id) == (course_id, owner_id) else None

        app.dependency_overrides[get_auth_service] = Auth
        app.dependency_overrides[get_course_service] = lambda: CourseService(CourseRepository())
        try:
            client = TestClient(app)
            self.assertEqual(client.get(f"/api/v1/courses/{course_id}").status_code, 401)
            self.assertEqual(client.get(
                f"/api/v1/courses/{course_id}", headers={"Authorization": "Bearer alice"}
            ).status_code, 200)
            response = client.get(
                f"/api/v1/courses/{course_id}", headers={"Authorization": "Bearer bob"}
            )
            self.assertEqual(response.status_code, 404)
        finally:
            app.dependency_overrides.clear()
