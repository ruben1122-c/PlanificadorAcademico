import { useEffect, useState } from "react";
import { apiRequest } from "../api/client";

type Request = { user_id: string; email: string; requested_at: string };

export function AdminRequests({ token }: { token: string }) {
  const [requests, setRequests] = useState<Request[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  async function load() {
    setLoading(true);
    try {
      setRequests(await apiRequest<Request[]>("/admin/requests", { token }));
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudieron cargar las solicitudes."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [token]);
  async function review(id: string, status: "approved" | "rejected") {
    setBusy(id);
    try {
      await apiRequest(`/admin/requests/${encodeURIComponent(id)}`, { method: "PATCH", token, body: { status } });
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo revisar la solicitud."); }
    finally { setBusy(null); }
  }
  return <details className="card" style={{ marginBottom: "1rem" }}>
    <summary><strong>Administrar solicitudes de acceso</strong></summary>
    <p>Revisa las cuentas pendientes antes de permitir su acceso.</p>
    {error && <p className="alert alert--error" role="alert">{error}</p>}
    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()} disabled={loading}>Actualizar</button>
    {loading ? <p>Cargando solicitudes…</p> : requests.length === 0 ? <p>No hay solicitudes pendientes.</p> :
      requests.map(item => <div key={item.user_id} style={{ padding: "1rem 0", borderBottom: "1px solid #d6e0e8" }}>
        <strong>{item.email}</strong><p>Solicitada: {new Date(item.requested_at).toLocaleString("es-PE")}</p>
        <div className="btn-row"><button className="btn btn-primary" type="button" disabled={busy !== null} onClick={() => void review(item.user_id, "approved")}>Aprobar</button>
        <button className="btn btn-secondary" type="button" disabled={busy !== null} onClick={() => void review(item.user_id, "rejected")}>Rechazar</button></div>
      </div>)}
  </details>;
}
