import unittest
from unittest.mock import MagicMock
from uuid import uuid4

from fastapi.testclient import TestClient
from app.api.dependencies import get_access_repository, get_auth_service, get_course_service
from app.domain.models import AuthenticatedUser, AuthSession
from app.main import app


class ApprovalTests(unittest.TestCase):
    def setUp(self):
        self.user = AuthenticatedUser(uuid4(), "student@example.com")
        self.repo = MagicMock()
        self.repo.get.return_value = {"status": "pending", "role": "student"}
        auth = MagicMock()
        auth.get_current_user.return_value = self.user
        auth.login.return_value = AuthSession("token", "bearer", 300, None, self.user)
        app.dependency_overrides[get_auth_service] = lambda: auth
        app.dependency_overrides[get_access_repository] = lambda: self.repo
        self.courses = MagicMock()
        self.courses.list_courses.return_value = []
        app.dependency_overrides[get_course_service] = lambda: self.courses
        self.client = TestClient(app)
        self.addCleanup(app.dependency_overrides.clear)
        self.addCleanup(self.client.close)

    def test_pending_cannot_login_or_use_bearer_and_has_no_cookie(self):
        response = self.client.post("/api/v1/auth/session", headers={"Origin": "http://localhost:5173"},
                                    json={"email": self.user.email, "password": "password"})
        self.assertEqual(response.status_code, 403)
        self.assertIn("pendiente", response.json()["detail"])
        self.assertNotIn("set-cookie", response.headers)
        self.assertEqual(self.client.get("/api/v1/courses", headers={"Authorization": "Bearer token"}).status_code, 403)
        self.courses.list_courses.assert_not_called()

    def test_confirmed_email_pending_shows_both_states(self):
        confirmed = AuthenticatedUser(uuid4(), "confirmed@example.com", email_confirmed=True)
        app.dependency_overrides[get_auth_service] = lambda: MagicMock(
            get_current_user=MagicMock(return_value=confirmed))
        response = self.client.get("/api/v1/auth/me", headers={"Authorization": "Bearer token"})
        self.assertEqual(response.status_code, 403)
        self.assertIn("correo está confirmado", response.json()["detail"])
        self.assertIn("pendiente de aprobación", response.json()["detail"])

    def test_rejected_and_absent_access_are_denied(self):
        for access in ({"status": "rejected", "role": "student"}, None):
            self.repo.get.return_value = access
            self.assertEqual(self.client.get("/api/v1/auth/me", headers={"Authorization": "Bearer token"}).status_code, 403)

    def test_access_is_checked_again_after_status_changes(self):
        headers = {"Authorization": "Bearer token"}
        self.repo.get.return_value = {"status": "approved", "role": "student"}
        self.assertEqual(self.client.get("/api/v1/auth/me", headers=headers).status_code, 200)
        self.repo.get.return_value = {"status": "rejected", "role": "student"}
        self.assertEqual(self.client.get("/api/v1/auth/me", headers=headers).status_code, 403)

    def test_only_admin_can_review_and_repeated_review_conflicts(self):
        headers = {"Authorization": "Bearer token"}
        self.repo.get.return_value = {"status": "approved", "role": "student"}
        self.assertEqual(self.client.get("/api/v1/admin/requests", headers=headers).status_code, 403)
        self.repo.get.return_value = {"status": "approved", "role": "admin"}
        self.repo.pending.return_value = []
        self.assertEqual(self.client.get("/api/v1/admin/requests", headers=headers).status_code, 200)
        target = uuid4()
        self.repo.review.side_effect = [True, False]
        url = f"/api/v1/admin/requests/{target}"
        self.assertEqual(self.client.patch(url, headers=headers, json={"status": "approved"}).status_code, 200)
        self.repo.review.assert_called_with(target, self.user.id, "approved")
        self.assertEqual(self.client.patch(url, headers=headers, json={"status": "approved"}).status_code, 409)
        self.assertEqual(self.client.patch(url, headers=headers, json={"status": "admin"}).status_code, 422)
