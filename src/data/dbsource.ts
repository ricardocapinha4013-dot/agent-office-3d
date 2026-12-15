/**
 * Fonte de dados real: lê a tabela `agents` da Supabase e traduz as mudanças de estado
 * para eventos normalizados que o motor do escritório já sabe tratar (mesas, reuniões, etc.).
 * Só lê. As escritas são feitas pelo Alfredo (servidor), nunca pelo browser.
 */
import { OfficeEngine, type EngineChange } from '../../shared/engine.ts';
import type { AgentState, NormalizedEvent, OfficeSnapshot } from '../../shared/protocol.ts';
import type { DemoSink } from './demo.ts';
import { DEMO_ENGINE_OPTIONS } from './demo.ts';

export interface DbSourceOptions {
  url: string;
  key: string;
  sink: DemoSink;
  pollMs?: number;
  firstPollDelayMs?: number;
  fetchImpl?: typeof fetch;
}

interface AgentRow {
  id: string;
  name: string;
  role: string | null;
  state: AgentState;
  current_task: string | null;
}

const PROJECT = 'escritorio-kapinha';

export class DbSource {
  readonly engine: OfficeEngine;
  private readonly opts: DbSourceOptions;
  private readonly known = new Map<string, { state: AgentState; task: string | null }>();
  private unsubscribe: (() => void) | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private lastError: string | null = null;

  constructor(opts: DbSourceOptions) {
    this.opts = opts;
    this.engine = new OfficeEngine(DEMO_ENGINE_OPTIONS, () => Date.now());
    this.unsubscribe = this.engine.subscribe((c: EngineChange) => {
      const sink = this.opts.sink;
      if (c.type === 'agent.upsert') sink.upsertAgent(c.agent);
      else if (c.type === 'agent.remove') sink.removeAgent(c.key);
      else if (c.type === 'activity') sink.pushActivity(c.entry);
    });
    this.opts.sink.applySnapshot(this.engine.snapshot() as OfficeSnapshot);
  }

  get error(): string | null {
    return this.lastError;
  }

  start(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => this.engine.tick(Date.now()), 1000);
    // A primeira leitura espera o escritório estabilizar. Se os agentes chegarem logo ao
    // abrir a página, o 3D trata-os como "já estavam lá" e põe-nos sentados. Depois disso,
    // chegam a andar pela porta.
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      void this.poll();
      this.pollTimer = setInterval(() => void this.poll(), this.opts.pollMs ?? 3000);
    }, this.opts.firstPollDelayMs ?? 2500);
  }

  dispose(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.startTimer) clearTimeout(this.startTimer);
    this.tickTimer = null;
    this.pollTimer = null;
    this.startTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const f = this.opts.fetchImpl ?? fetch;
      const res = await f(`${this.opts.url}/rest/v1/agents?select=id,name,role,state,current_task`, {
        headers: { apikey: this.opts.key, Authorization: `Bearer ${this.opts.key}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = (await res.json()) as AgentRow[];
      this.lastError = null;
      this.apply(rows);
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
    }
  }

  /** Converte o estado de cada linha em eventos. Só dispara quando algo mudou. */
  apply(rows: AgentRow[]): void {
    const now = Date.now();
    const seen = new Set<string>();
    for (const r of rows) {
      seen.add(r.id);
      const prev = this.known.get(r.id);
      const base = {
        provider: 'claude-code' as const,
        sessionId: `db-${r.id}`,
        projectName: PROJECT,
        projectPath: `~/projects/${PROJECT}`,
        agentName: r.name,
        agentRole: r.role ?? undefined,
        simulated: false,
        ts: now,
      };
      const emit = (kind: NormalizedEvent['kind'], extra: Partial<NormalizedEvent> = {}) =>
        this.engine.ingest({ ...base, kind, ...extra } as NormalizedEvent);

      if (!prev) {
        emit('session.start', { reason: 'startup' } as Partial<NormalizedEvent>);
      }
      const task = r.current_task ?? null;
      const changed = !prev || prev.state !== r.state || prev.task !== task;
      if (changed && (!prev || prev.state !== r.state || prev.task !== task)) {
        switch (r.state) {
          case 'working':
            if (task && (!prev || prev.task !== task)) emit('task.created', { detail: task } as Partial<NormalizedEvent>);
            if (!prev || prev.state !== 'working') emit('prompt.submit');
            break;
          case 'waiting':
            emit('notification', { notificationType: 'permission_prompt' } as Partial<NormalizedEvent>);
            break;
          case 'done':
            emit('task.completed', task ? ({ detail: task } as Partial<NormalizedEvent>) : {});
            emit('turn.stop');
            break;
          case 'error':
            emit('turn.error', { errorKind: 'api_error' } as Partial<NormalizedEvent>);
            break;
          case 'disconnected':
            emit('session.end');
            break;
          case 'available':
            if (prev && prev.state !== 'available') emit('turn.stop');
            break;
          default:
            break;
        }
      }
      this.known.set(r.id, { state: r.state, task });
    }
    for (const id of [...this.known.keys()]) {
      if (!seen.has(id)) {
        this.known.delete(id);
        this.engine.ingest({
          provider: 'claude-code',
          sessionId: `db-${id}`,
          projectName: PROJECT,
          projectPath: `~/projects/${PROJECT}`,
          agentName: id,
          simulated: false,
          kind: 'session.end',
          ts: now,
        } as NormalizedEvent);
      }
    }
  }
}
