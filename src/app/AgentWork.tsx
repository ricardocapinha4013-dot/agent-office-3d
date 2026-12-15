/**
 * "Trabalho" do agente: tarefas e último relatório guardados na Supabase.
 * Só lê (anon key). Aparece no painel de detalhe quando o agente vem da base (sessão `db-<id>`).
 */
import { useEffect, useState } from 'react';

const DB_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const DB_KEY = import.meta.env.VITE_SUPABASE_KEY as string | undefined;

interface TaskRow {
  id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
}
interface ReportRow {
  body: string;
  created_at: string;
}

const STATUS_PT: Record<string, string> = {
  pendente: 'pendente',
  em_curso: 'em curso',
  concluida: 'concluída',
  bloqueada: 'bloqueada',
  cancelada: 'cancelada',
};

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${DB_URL}/rest/v1/${path}`, {
    headers: { apikey: DB_KEY ?? '', Authorization: `Bearer ${DB_KEY ?? ''}` },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export function dbAgentId(sessionId: string): string | null {
  return sessionId.startsWith('db-') ? sessionId.slice(3) : null;
}

export function AgentWork({ sessionId }: { sessionId: string }) {
  const agentId = dbAgentId(sessionId);
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [report, setReport] = useState<ReportRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!agentId || !DB_URL || !DB_KEY) return;
    let alive = true;
    const load = async () => {
      try {
        const [t, r] = await Promise.all([
          get<TaskRow[]>(`tasks?select=id,title,status,created_at,updated_at&agent_id=eq.${agentId}&order=created_at.desc&limit=10`),
          get<ReportRow[]>(`reports?select=body,created_at&agent_id=eq.${agentId}&order=created_at.desc&limit=1`),
        ]);
        if (!alive) return;
        setTasks(t);
        setReport(r[0] ?? null);
        setError(null);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    const id = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [agentId]);

  if (!agentId) return null;

  return (
    <section className="mt-5">
      <h3 className="mb-2 font-mono text-[10px] tracking-wide text-ink-400 uppercase">Trabalho</h3>
      {error && <p className="text-xs text-ink-400">Sem ligação à base ({error}).</p>}
      {!error && tasks === null && <p className="text-xs text-ink-400">A carregar…</p>}
      {tasks && tasks.length === 0 && <p className="text-xs text-ink-400">Ainda não tem tarefas.</p>}
      {tasks && tasks.length > 0 && (
        <ul className="mb-3 space-y-1.5">
          {tasks.map((t) => (
            <li key={t.id} className="rounded border border-ink-700 px-2 py-1.5">
              <div className="text-xs text-ink-100">{t.title}</div>
              <div className="font-mono text-[10px] text-ink-400">
                {STATUS_PT[t.status] ?? t.status} · {fmt(t.created_at)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {report && (
        <div className="rounded border border-ink-700 p-2">
          <div className="mb-1 font-mono text-[10px] text-ink-400">Último relatório · {fmt(report.created_at)}</div>
          <pre className="max-h-72 overflow-auto font-sans text-xs leading-relaxed whitespace-pre-wrap text-ink-200">{report.body}</pre>
        </div>
      )}
    </section>
  );
}
