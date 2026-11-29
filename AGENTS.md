# Repository Guidelines

## Project Structure

- `frontend/src/` contains the React and TypeScript app. Put views in `components/`, shared behavior in `hooks/`, HTTP calls in `api/client.ts`, and API types in `types/api.ts`. Workspace routes live in `workspaceRoutes.ts`.
- `backend/app/` separates FastAPI routes and schemas, application services, domain rules and ports, and infrastructure adapters. `app/worker.py` processes PostgreSQL jobs for extraction, planning, and file cleanup.
- `backend/tests/` contains backend tests. Presentation material and demo PDFs in `docs/`, and SQL in `backend/supabase/migrations/`, are shared separately.

## Build, Test, and Development

Run the following commands from the indicated directory. See [README.md](README.md) for environment setup.

- From `frontend/`, run `npm ci` to install locked dependencies, `npm run dev` to start Vite, and `npm run build` to type-check and bundle the app.
- From `backend/`, create and activate a Python virtual environment and run `python -m pip install -r requirements.txt`. Start the API with `python -m uvicorn app.main:app --reload --port 8000` and the worker in a separate terminal with `python -m app.worker`.
- Apply the separately supplied SQL to a development database with `python -m scripts.apply_migrations`. Run the backend suite with `python -m unittest discover -s tests -v`.

## Style and Testing

Use four-space indentation and `snake_case` in Python. Use two-space indentation, PascalCase component filenames, and `use...` hook names in TypeScript. Keep user-facing copy in Spanish. Use shared styles and keep database and provider calls in backend adapters.

Name backend tests `test_*.py` and use `unittest` and FastAPI `TestClient` as appropriate. Mock external services for routine tests. For workflow changes, verify the affected path across the browser, API, and worker with test accounts. Run the frontend build for changes to React or API types.

## Commits and Pull Requests

Follow the recent history with short Spanish subjects prefixed by `feat:` or `fix:`. Keep changes focused. Describe the behavior and verification in the pull request, link any relevant issue, and include screenshots for visible changes. Call out migration or configuration requirements. Commit `.env.example` templates and keep real environment files, credentials, and personal PDFs private.
