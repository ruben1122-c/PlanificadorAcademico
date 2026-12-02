import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { login, register } from "../api/client";
import type { LoginResponse } from "../types/api";

interface LoginFormProps {
  onLoginSuccess: (session: LoginResponse) => void;
}

export function LoginForm({ onLoginSuccess }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [registering, setRegistering] = useState(false);
  const [registrationRequested, setRegistrationRequested] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);

  useLayoutEffect(() => {
    if (focusHeading.current) {
      heading.current?.focus();
      focusHeading.current = false;
    }
  }, [registering]);

  function changeMode(next: boolean) {
    focusHeading.current = true;
    setRegistering(next);
    setPassword("");
    setShowPassword(false);
    setRegistrationRequested(false);
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);

    setRegistrationRequested(false);
    try {
      if (registering) {
        await register(email, password);
        changeMode(false);
        setRegistrationRequested(true);
        return;
      }
      const session = await login(email, password);
      onLoginSuccess(session);
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : registering ? "Error al crear la cuenta." : "Error al iniciar sesión.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card auth-card" aria-labelledby="login-heading">
      <div className="card-header">
        <div key={registering ? "register" : "login"} className="auth-mode-heading">
          <h2 id="login-heading" className="card-title" ref={heading} tabIndex={-1}>
            {registering ? "Crear cuenta" : "Iniciar sesión"}
          </h2>
          <p className="card-subtitle">
            {registering ? "Regístrate con tu correo electrónico." : "Accede a tus cursos, sílabos y cronograma de estudio."}
          </p>
        </div>
      </div>

      <form className="form-stack" onSubmit={(e) => void handleSubmit(e)} aria-busy={submitting}>
        <div className="form-field">
          <label className="form-label" htmlFor="login-email">
            Correo electrónico
          </label>
          <input
            id="login-email"
            className="form-input"
            type="email"
            autoComplete="email"
            required
            readOnly={submitting}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="usuario@universidad.edu"
          />
        </div>

        <div className="form-field">
          <label className="form-label" htmlFor="login-password">
            Contraseña
          </label>
          <input
            id="login-password"
            className="form-input"
            type={showPassword ? "text" : "password"}
            autoComplete={registering ? "new-password" : "current-password"}
            minLength={registering ? 8 : undefined}
            aria-describedby={registering ? "login-password-requirement" : undefined}
            readOnly={submitting}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Ingresa tu contraseña"
          />
          <button
            type="button"
            className="btn auth-text-button auth-password-toggle"
            aria-controls="login-password"
            onClick={() => setShowPassword(!showPassword)}
          >
            {showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
          </button>
          {registering && <small id="login-password-requirement">Al menos 8 caracteres.</small>}
        </div>

        {registrationRequested && (
          <div className="alert alert--info" role="status">
            <strong>Revisa tu correo para confirmar tu cuenta</strong>
            <p>Si la solicitud es válida, recibirás un enlace de confirmación. Después podrás iniciar sesión.</p>
          </div>
        )}

        {error && (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {submitting ? (registering ? "Creando cuenta…" : "Ingresando…") : registering ? "Crear cuenta" : "Ingresar"}
        </button>
        <button
          type="button"
          className="btn auth-text-button"
          disabled={submitting}
          onClick={() => changeMode(!registering)}
        >
          {registering ? "Volver a iniciar sesión" : "Crear una cuenta"}
        </button>
      </form>
    </section>
  );
}
