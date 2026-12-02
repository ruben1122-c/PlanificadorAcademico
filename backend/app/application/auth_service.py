from app.domain.exceptions import ValidationError
from app.domain.models import AuthSession, AuthenticatedUser
from app.domain.ports import AuthGateway


class AuthService:
    """Application service for authentication use cases."""

    def __init__(self, auth_gateway: AuthGateway) -> None:
        self._auth_gateway = auth_gateway

    def register(self, email: str, password: str, redirect_url: str) -> None:
        email = email.strip()
        if len(email) > 320 or email.count("@") != 1 or any(char.isspace() for char in email):
            raise ValidationError("Ingresa un correo electrónico válido.")
        local_part, domain = email.split("@")
        if not local_part or not domain:
            raise ValidationError("Ingresa un correo electrónico válido.")
        if len(password) < 8 or len(password.encode("utf-8")) > 72:
            raise ValidationError("Usa una contraseña de al menos 8 caracteres y hasta 72 bytes.")
        self._auth_gateway.register_with_password(email, password, redirect_url)

    def login(self, email: str, password: str) -> AuthSession:
        """Authenticate a user with email and password."""
        normalized_email = email.strip()
        if not normalized_email or not password:
            raise ValidationError("El correo y la contraseña son obligatorios.")
        return self._auth_gateway.login_with_password(normalized_email, password)

    def get_current_user(self, access_token: str) -> AuthenticatedUser:
        """Verify a bearer token and return the authenticated user."""
        token = access_token.strip()
        if not token:
            raise ValidationError("El token Bearer es obligatorio.")
        return self._auth_gateway.get_user_from_token(token)

    def logout(self, access_token: str) -> None:
        self._auth_gateway.revoke_session(access_token)
