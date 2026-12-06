import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { login, register } from "../api/client";
import type { LoginResponse } from "../types/api";
import "./LoginForm.css";

interface LoginFormProps {
  onLoginSuccess: (session: LoginResponse) => void;
  healthOnline: boolean;
  healthLoading: boolean;
  healthError: string | null;
  onRetryHealth: () => void;
  sessionNotice?: string | null;
}

const LOGIN_HIGHLIGHTS = [
  {
    id: "pdf",
    title: "Extracción de actividades desde sílabos PDF",
    description:
      "Identifica exámenes, entregas y ponderaciones directamente desde el texto de tu sílabo.",
  },
  {
    id: "evidence",
    title: "Revisión humana con citas verificables por página",
    description:
      "Cada fecha propuesta incluye su cita literal y página para que confirmes antes de planificar.",
  },
  {
    id: "schedule",
    title: "Bloques de estudio adaptados a tu disponibilidad",
    description:
      "Organiza sesiones sin solapamientos dentro de tus horarios libres reales y antes de cada entrega.",
  },
] as const;

const REGISTER_STEPS = [
  {
    id: "account",
    title: "1. Crea tu cuenta con tu correo",
    description:
      "Accede a tu espacio personal de cursos, sílabos y cronogramas de estudio.",
  },
  {
    id: "upload",
    title: "2. Sube tu sílabo PDF y valida fechas",
    description:
      "Extrae actividades evaluables y revisa cualquier conflicto de fechas con su cita exacta.",
  },
  {
    id: "plan",
    title: "3. Genera tu cronograma realista",
    description:
      "Registra tu disponibilidad semanal y obtén un plan de estudio adaptado a tu tiempo.",
  },
] as const;

function BrandMarkIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3L2 8l10 5 10-5-10-5z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M6 10.5V16c0 1.66 2.69 3 6 3s6-1.34 6-3v-5.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function HighlightIcon({ kind }: { kind: string }) {
  if (kind === "pdf" || kind === "upload") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path d="M14 3v5h5M9 13h6M9 17h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "evidence" || kind === "account") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="5" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8 3v4M16 3v4M3 10h18M8 14h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <path d="M3 7l9 6 9-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="5" y="11" width="14" height="10" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function EyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3 3l18 18M10.58 10.58a2 2 0 0 0 2.84 2.84M9.88 5.09A10.94 10.94 0 0 1 12 5c5 0 9.27 3.11 10.5 7.5a11.05 11.05 0 0 1-4.17 5.56M6.61 6.61A10.97 10.97 0 0 0 1.5 12.5C2.73 16.89 7 20 12 20a10.9 10.9 0 0 0 5.39-1.41"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

function ArrowRightIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5 12h14m-6-6l6 6-6 6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LoginForm({
  onLoginSuccess,
  healthOnline,
  healthLoading,
  healthError,
  onRetryHealth,
  sessionNotice,
}: LoginFormProps) {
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
      setError(
        err instanceof Error
          ? err.message
          : registering
            ? "Error al crear la cuenta."
            : "Error al iniciar sesión.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  const statusDotClass = healthLoading
    ? "status-dot--loading"
    : healthOnline
      ? "status-dot--ok"
      : "status-dot--error";

  const statusText = healthLoading
    ? "Verificando servicio..."
    : healthOnline
      ? "Servicio en línea"
      : "Sin conexión";

  const editorialItems = registering ? REGISTER_STEPS : LOGIN_HIGHLIGHTS;

  return (
    <div className="auth-shell">
      <header className="auth-mobile-header">
        <div className="auth-mobile-header-top">
          <div className="auth-mobile-brand">
            <span className="auth-brand-mark">
              <BrandMarkIcon />
            </span>
            <h1 className="auth-mobile-title">Planificador Académico</h1>
          </div>
          <div className="auth-mobile-status">
            <span className="auth-mobile-pill" aria-live="polite">
              <span className={`status-dot ${statusDotClass}`} aria-hidden="true" />
              <span>{statusText}</span>
            </span>
            {healthError && !healthLoading && (
              <button
                type="button"
                className="btn btn-ghost-light auth-status-retry"
                onClick={onRetryHealth}
              >
                Reintentar
              </button>
            )}
          </div>
        </div>
        <p className="auth-mobile-subtitle">
          Gestión de cursos, sílabos y cronograma
        </p>
      </header>

      <aside className="auth-brand-panel" aria-label="Resumen de la plataforma">
        <div className="auth-brand-header">
          <span className="auth-brand-mark">
            <BrandMarkIcon />
          </span>
          <div>
            <h1 className="auth-brand-name">Planificador Académico</h1>
            <span className="auth-brand-kicker">Gestión de cursos y cronogramas</span>
          </div>
        </div>

        <div className="auth-editorial-body">
          <p className="auth-editorial-title">
            {registering
              ? "Organiza tus cursos y tu tiempo de estudio"
              : "De tus sílabos a tu plan de estudio"}
          </p>
          <p className="auth-editorial-copy">
            {registering
              ? "Crea tu cuenta para centralizar tus cursos, revisar fechas con evidencia y planificar tus sesiones."
              : "Sube tus sílabos en PDF, valida cada fecha con su cita de página y distribuye tu estudio según tu disponibilidad."}
          </p>

          <ul className="auth-highlights">
            {editorialItems.map((item) => (
              <li key={item.id} className="auth-highlight-item">
                <span className="auth-highlight-icon">
                  <HighlightIcon kind={item.id} />
                </span>
                <div>
                  <strong className="auth-highlight-title">{item.title}</strong>
                  <p className="auth-highlight-desc">{item.description}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <p className="auth-editorial-footer">
          Diseñado para organizar tu carga universitaria con evidencia verificable.
        </p>
      </aside>

      <main className="auth-main-panel">
        <div className="auth-card-wrap">
          <section className="auth-card" aria-labelledby="login-heading">
            <div className="auth-card-topbar">
              <span
                className={`auth-status-pill ${
                  healthLoading
                    ? ""
                    : healthOnline
                      ? "auth-status-pill--ok"
                      : "auth-status-pill--error"
                }`}
                aria-live="polite"
              >
                <span className={`status-dot ${statusDotClass}`} aria-hidden="true" />
                <span>{statusText}</span>
              </span>
              {healthError && !healthLoading && (
                <button
                  type="button"
                  className="btn btn-secondary auth-status-retry"
                  onClick={onRetryHealth}
                >
                  Reintentar
                </button>
              )}
            </div>

            {sessionNotice && (
              <p className="alert alert--warning alert--mb" role="status">
                {sessionNotice}
              </p>
            )}

            {registrationRequested && (
              <div className="auth-confirmation-banner" role="status">
                <span className="auth-confirmation-icon">
                  <MailIcon />
                </span>
                <div>
                  <strong>Solicitud de registro enviada</strong>
                  <p>
                    Si la solicitud es válida, revisa tu correo para confirmar la cuenta.
                    Un administrador deberá aprobarla antes de que puedas acceder.
                  </p>
                </div>
              </div>
            )}

            <div key={registering ? "register" : "login"} className="auth-mode-heading">
              <h2
                id="login-heading"
                className="auth-card-title"
                ref={heading}
                tabIndex={-1}
              >
                {registering ? "Crear cuenta" : "Iniciar sesión"}
              </h2>
              <p className="auth-card-subtitle">
                {registering
                  ? "Regístrate con tu correo electrónico."
                  : "Accede a tus cursos, sílabos y cronograma de estudio."}
              </p>
            </div>

            <form
              className="form-stack"
              onSubmit={(e) => void handleSubmit(e)}
              aria-busy={submitting}
            >
              <div className="form-field">
                <label className="form-label" htmlFor="login-email">
                  Correo electrónico
                </label>
                <div className="auth-input-wrap">
                  <span className="auth-input-icon">
                    <MailIcon />
                  </span>
                  <input
                    id="login-email"
                    className="form-input auth-input"
                    type="email"
                    autoComplete="email"
                    required
                    readOnly={submitting}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="usuario@universidad.edu"
                  />
                </div>
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="login-password">
                  Contraseña
                </label>
                <div className="auth-input-wrap">
                  <span className="auth-input-icon">
                    <LockIcon />
                  </span>
                  <input
                    id="login-password"
                    className="form-input auth-input auth-input--password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={registering ? "new-password" : "current-password"}
                    minLength={registering ? 8 : undefined}
                    aria-describedby={
                      registering ? "login-password-requirement" : undefined
                    }
                    readOnly={submitting}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Ingresa tu contraseña"
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    aria-controls="login-password"
                    aria-label={
                      showPassword ? "Ocultar contraseña" : "Mostrar contraseña"
                    }
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    <EyeIcon visible={showPassword} />
                  </button>
                </div>
                {registering && (
                  <small id="login-password-requirement" className="form-help">
                    Al menos 8 caracteres.
                  </small>
                )}
              </div>

              {registering && (
                <div className="auth-register-note">
                  <span className="auth-register-note-icon">
                    <MailIcon />
                  </span>
                  <span>
                    Confirma tu correo si recibes un enlace; un administrador debe aprobar tu solicitud.
                  </span>
                </div>
              )}

              {error && (
                <div className="alert alert--error" role="alert">
                  {error}
                </div>
              )}

              <button
                type="submit"
                className="btn btn-primary auth-submit-btn"
                disabled={submitting}
              >
                <span>
                  {submitting
                    ? registering
                      ? "Creando cuenta…"
                      : "Ingresando…"
                    : registering
                      ? "Crear cuenta"
                      : "Ingresar"}
                </span>
                {!submitting && <ArrowRightIcon />}
              </button>
            </form>

            <div className="auth-switch-row">
              <span>
                {registering ? "¿Ya tienes cuenta?" : "¿No tienes cuenta?"}
              </span>
              <button
                type="button"
                className="btn auth-switch-btn"
                disabled={submitting}
                onClick={() => changeMode(!registering)}
              >
                {registering ? "Volver a iniciar sesión" : "Crear una cuenta"}
              </button>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
