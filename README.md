# Planificador Académico

Aplicación de planificación académica con React, FastAPI y LangGraph. La interfaz se comunica con FastAPI. El backend integra Supabase Auth, PostgreSQL, Storage y un modelo de lenguaje (Groq por defecto u OpenAI).

## Requisitos previos

- Python 3.10+
- Node.js 20.19+ (rama 20) o 22.12+ y npm

## 1. Variables de entorno

Copia los archivos de ejemplo sin modificar los originales:

- **Backend**: copia `backend/.env.example` a `backend/.env`
- **Frontend**: copia `frontend/.env.example` a `frontend/.env`

Valores esperados para ejecución local:

- `backend/.env`: `FRONTEND_ORIGIN=http://localhost:5173`
- `frontend/.env`: `VITE_API_BASE_URL=http://localhost:8000/api/v1`

Para usar cursos y sílabos, completa `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` y `GROQ_API_KEY` en `backend/.env`. Para usar OpenAI en lugar de Groq, define `LLM_PROVIDER=openai`, `GPT_APIKEY` y, si quieres otro modelo, `OPENAI_MODEL` (por defecto `gpt-5-mini`). Habilita el inicio de sesión por correo y contraseña en Supabase Auth y crea allí las dos cuentas de prueba. Usa una base de desarrollo para aplicar las migraciones.

Con `LLM_PROVIDER=groq` (el valor predeterminado), una clave `GPT_APIKEY` o `OPENAI_API_KEY` habilita OpenAI como respaldo de Documental. Si Groq falla dos veces en una página por un error de formato o temporal, el worker envía solo esa página a OpenAI y vuelve a usar Groq para la siguiente. El respaldo usa `OPENAI_MODEL` o `gpt-5-mini` y conserva la validación de citas y fechas. En Azure, estas variables se leen del `.env` de la VM.

La sesión web usa una cookie `HttpOnly`. Usa `localhost` para ambos procesos en local. En HTTPS, sirve frontend y API desde el mismo sitio y configura `FRONTEND_ORIGIN` con el origen exacto del frontend. La sesión solicita un nuevo inicio de sesión al vencer.

### Registro de cuentas

En Supabase Auth, habilita el registro por correo y **Confirm email**. Agrega
`http://localhost:5173/iniciar-sesion` a las URL de redirección permitidas.
El botón **Crear una cuenta** envía la solicitud de registro. Después de
confirmar el correo, el usuario vuelve a la pantalla para iniciar sesión.

Para probar la entrega de correos con Supabase alojado, usa un destinatario
autorizado por el servicio de correo del proyecto o configura un SMTP personalizado.
Al publicar, usa el dominio HTTPS en `FRONTEND_ORIGIN`, `AUTH_CONFIRM_REDIRECT_URL`
y en la configuración de URL de Supabase. Configura también SMTP para usuarios externos.

## 2. Ejecutar el Backend (FastAPI)

Para preparar una base de desarrollo, coloca los archivos SQL que se entregan por separado en `backend/supabase/migrations/` y ejecuta `python -m scripts.apply_migrations` desde `backend/` con el entorno virtual activo. Puedes arrancar FastAPI y comprobar el endpoint de salud antes de recibir los SQL.

La migración `0014_agent_job_quota.sql` habilita la cuota compartida de 10 análisis y planes nuevos por cuenta en una ventana de una hora. Consultar una ejecución existente no consume cuota.

Aplica `20261205020818_one_active_syllabus_per_course.sql` antes de iniciar la API y el worker con el flujo de sílabo activo. Si un curso ya tenía un PDF, queda activo automáticamente. Si tenía varios, el usuario elige el correcto en **Sílabo y revisión**.

Aplica `20261205032732_study_block_progress.sql` antes de desplegar el cronograma con seguimiento. La columna nueva registra cuándo se completó un bloque. Al recalcular, el worker descuenta el tiempo completado de cada actividad.

Desde la carpeta `backend/`:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

El endpoint de salud quedará disponible en:

- `GET http://localhost:8000/api/v1/health` → `{"status": "ok"}`

## 3. Ejecutar el Worker Durable (PostgreSQL)

La extracción de sílabos y la planificación de estudio se encolan en PostgreSQL y se procesan en un proceso separado (sin `BackgroundTasks` en FastAPI). En otra terminal, desde la carpeta `backend/` con el entorno virtual activado:

```powershell
python -m app.worker
```

Parámetros opcionales en `backend/.env`:

- `WORKER_JOB_TIMEOUT_SECONDS=120` (tiempo máximo acotado por ejecución)
- `WORKER_LEASE_SECONDS=180` (lease en PostgreSQL; debe ser mayor que `WORKER_JOB_TIMEOUT_SECONDS`)
- `WORKER_POLL_INTERVAL_SECONDS=1.0`
- `WORKER_MAX_ATTEMPTS=3`

El worker reclama ejecuciones con `UPDATE ... FOR UPDATE SKIP LOCKED`, recupera ejecuciones con lease expirado sin duplicar resultados, registra etapa y tiempos (`stage`, `stage_timings`) y sanea errores de proveedores antes de exponerlos al usuario. El acceso directo de `anon`/`authenticated` a tablas de aplicación y a Storage queda deshabilitado; solo el backend accede mediante `DATABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`.

## 4. Ejecutar el Frontend (React + Vite)

En otra terminal, desde la carpeta `frontend/`:

```powershell
npm ci
npm run dev
```

Abre `http://localhost:5173`. El sílabo ficticio y el guion de demostración se entregan por separado con la carpeta `docs/`.

Las rutas de la interfaz permiten abrir un curso o cronograma directamente y usar Atrás y Adelante. Si publicas `frontend/dist/` en un alojamiento estático, configura una reescritura de las rutas del frontend a `/index.html` para que funcionen los enlaces directos. Mantén los archivos estáticos y las solicitudes a FastAPI en su destino correspondiente.

En **Sílabo y revisión**, primero pulsa **Subir sílabo PDF**. Cuando aparezca el documento guardado, pulsa **Extraer con IA**. Puedes recargar durante la carga o el análisis y volver al mismo curso. Si se interrumpió la transferencia, espera a que venza la reserva de cinco minutos y vuelve a seleccionar el archivo. Si el PDF ya está guardado y falla el análisis, usa **Reintentar análisis** sobre el documento existente.

Usa **Actualizar sílabo** para reemplazar el archivo activo. El cambio se aplica cuando la carga termina correctamente. La revisión y los cronogramas nuevos usan la última extracción completada del PDF activo. Los cronogramas ya generados se conservan.

En **Mis cursos**, el botón **Eliminar** solicita confirmación. El curso y sus datos se retiran al confirmar. El worker elimina en segundo plano los PDF asociados del bucket privado. Esta función requiere la migración `0013_course_storage_cleanup.sql`.

## Verificación local

- Para el ensayo, usa cuentas de prueba de tu proyecto de Supabase. Si guardas sus credenciales en `backend/.env.test.local`, el archivo queda excluido. La API y el worker cargan su configuración desde `backend/.env`.
- Backend, desde `backend/`: `python -m unittest discover -s tests -v`.
- Frontend, desde `frontend/`: `npm run build`.
- Contratos HTTP: `http://localhost:8000/docs`.

## Despliegue

La guía para publicar en Azure con CI/CD está en [deploy/README.md](deploy/README.md).
