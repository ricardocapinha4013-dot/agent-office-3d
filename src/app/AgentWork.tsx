/**
 * "Trabalho" do agente: tarefas e os respetivos relatórios, guardados na Supabase.
 * Só lê (chave pública). Aparece no painel de detalhe quando o agente vem da base (sessão `db-<id>`).
 */
import { useEffect, useState } from 'react';

const DB_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const DB_KEY = import.meta.env.VITE_SUPABASE_KEY as string | undefined;

interface TaskRow {
  id: string;
  title: string;
  status: string;
  created_at: string;
}
interface ReportRow {
  task_id: string | null;
  body: string;
  created_at: string;
}

const STATUS: Record<string, { label: string; tone: string }> = {
  pendente: { label: 'pendente', tone: 'text-ink-400 border-ink-600' },
  em_curso: { label: 'em curso', tone: 'text-amber-300 border-amber-400/40' },
  concluida: { label: 'concluída', tone: 'text-emerald-300 border-emerald-400/40' },
  bloqueada: { label: 'bloqueada', tone: 'text-rose-300 border-rose-400/40' },
  cancelada: { label: 'cancelada', tone: 'text-ink-400 border-ink-600' },
};

export function dbAgentId(sessionId: string): string | null {
  return sessionId.startsWith('db-') ? sessionId.slice(3) : null;
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Títulos em maiúsculas (ex.: "RELATÓRIO", "ALERTA"), listas com "- " e parágrafos. */
export type Block = { kind: 'heading'; text: string } | { kind: 'list'; items: string[] } | { kind: 'para'; text: string };

export function parseReport(body: string): Block[] {
  const blocks: Block[] = [];
  let list: string[] | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'para', text: para.join(' ') });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push({ kind: 'list', items: list });
    list = null;
  };
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }
    const bullet = /^[-•]\s+(.*)$/.exec(line);
    if (bullet) {
      flushPara();
      if (!list) list = [];
      list.push(bullet[1]);
      continue;
    }
    const isHeading = line.length <= 70 && line === line.toUpperCase() && /[A-ZÀ-Ú]/.test(line) && !/^\d/.test(line);
    if (isHeading) {
      flushPara();
      flushList();
      blocks.push({ kind: 'heading', text: line.replace(/[:\s—-]+$/, '') });
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return blocks;
}

function ReportBody({ body }: { body: string }) {
  return (
    <div className="space-y-2 text-xs leading-relaxed text-ink-200">
      {parseReport(body).map((b, i) => {
        if (b.kind === 'heading')
          return (
            <h4 key={i} className="pt-1 font-mono text-[10px] tracking-wide text-ink-400 uppercase">
              {b.text}
            </h4>
          );
        if (b.kind === 'list')
          return (
            <ul key={i} className="ml-3 list-disc space-y-0.5 marker:text-ink-500">
              {b.items.map((it, j) => (
                <li key={j}>{it}</li>
              ))}
            </ul>
          );
        return <p key={i}>{b.text}</p>;
      })}
    </div>
  );
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${DB_URL}/rest/v1/${path}`, {
    headers: { apikey: DB_KEY ?? '', Authorization: `Bearer ${DB_KEY ?? ''}` },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export function AgentWork({ sessionId }: { sessionId: string }) {
  const agentId = dbAgentId(sessionId);
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [reports, setReports] = useState<ReportRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!agentId || !DB_URL || !DB_KEY) return;
    let alive = true;
    const load = async () => {
      try {
        const [t, r] = await Promise.all([
          get<TaskRow[]>(`tasks?select=id,title,status,created_at&agent_id=eq.${agentId}&order=created_at.desc&limit=10`),
          get<ReportRow[]>(`reports?select=task_id,body,created_at&agent_id=eq.${agentId}&order=created_at.desc&limit=20`),
        ]);
        if (!alive) return;
        setTasks(t);
        setReports(r);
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

  const byTask = new Map<string, ReportRow>();
  for (const r of reports) if (r.task_id && !byTask.has(r.task_id)) byTask.set(r.task_id, r);
  const orphan = reports.filter((r) => !r.task_id);

  return (
    <section className="mt-5">
      <h3 className="mb-2 font-mono text-[10px] tracking-wide text-ink-400 uppercase">Trabalho</h3>
      {error && <p className="text-xs text-ink-400">Sem ligação à base ({error}).</p>}
      {!error && tasks === null && <p className="text-xs text-ink-400">A carregar…</p>}
      {tasks && tasks.length === 0 && orphan.length === 0 && <p className="text-xs text-ink-400">Ainda não tem tarefas.</p>}

      <div className="space-y-3">
        {tasks?.map((t) => {
          const st = STATUS[t.status] ?? { label: t.status, tone: 'text-ink-400 border-ink-600' };
          const rep = byTask.get(t.id);
          return (
            <article key={t.id} className="rounded-md border border-ink-700 bg-ink-900/40 p-3">
              <div className="flex items-start justify-between gap-2">
                <h4 className="text-sm leading-snug font-medium text-ink-100">{t.title}</h4>
                <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] ${st.tone}`}>{st.label}</span>
              </div>
              <div className="mt-0.5 mb-2 font-mono text-[10px] text-ink-400">{fmt(t.created_at)}</div>
              {rep ? (
                <div className="border-t border-ink-700 pt-2">
                  <ReportBody body={rep.body} />
                </div>
              ) : (
                <p className="text-xs text-ink-400">Sem relatório ainda.</p>
              )}
            </article>
          );
        })}
      </div>

      {orphan.length > 0 && (
        <div className="mt-3 space-y-3">
          {orphan.map((r, i) => (
            <article key={`o${i}`} className="rounded-md border border-ink-700 p-3">
              <div className="mb-2 font-mono text-[10px] text-ink-400">Relatório · {fmt(r.created_at)}</div>
              <ReportBody body={r.body} />
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
