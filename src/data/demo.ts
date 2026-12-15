/**
 * Escritório Kapinha — 6 agentes. Ficam SEMPRE em repouso até existir uma tarefa real.
 * Não há tarefas, ferramentas nem falhas inventadas: o trabalho só começa com startWork()
 * e só termina com finishWork(). (Fase 3: estes dois métodos passam a ser chamados pela base de dados.)
 *   Alfredo (Manager), Gustavo (Rotina e Metas), Professor Bernardo (Escola),
 *   Senhor Pedro (Mercado), Marta (Candidaturas), Vitinho (Vinted).
 */
import { OfficeEngine, type EngineChange, type EngineOptions } from '../../shared/engine.ts';
import type { ActivityEntry, AgentSnapshot, NormalizedEvent, OfficeSnapshot } from '../../shared/protocol.ts';

export interface DemoSink {
  applySnapshot(snapshot: OfficeSnapshot): void;
  upsertAgent(agent: AgentSnapshot): void;
  removeAgent(key: string): void;
  pushActivity(entry: ActivityEntry): void;
}

export interface DemoOptions {
  sink?: DemoSink;
  seed?: number;
  startTime?: number;
  tickMs?: number;
}

export const DEMO_ENGINE_OPTIONS: Partial<EngineOptions> = {
  doneToAvailableMs: 14_000,
  subagentDoneLingerMs: 4_000,
  subagentRemoveMs: 4_000,
  sessionRemoveMs: 60_000,
  staleWorkingMs: 24 * 60 * 60_000,
  inactiveRemoveMs: 0,
  toolErrorBadgeMs: 5_000,
};

interface DemoProfile {
  id: 'alfredo' | 'gustavo' | 'bernardo' | 'pedro' | 'marta' | 'vitinho';
  sessionId: string;
  agentName: string;
  agentRole: string;
  projectName: string;
  model: string;
}

const PROJECT = 'escritorio-kapinha';
const MODEL = 'kapinha';

export const DEMO_PROFILES: readonly DemoProfile[] = [
  { id: 'alfredo', sessionId: 'demo-alfredo', agentName: 'Alfredo', agentRole: 'Manager · mão direita', projectName: PROJECT, model: MODEL },
  { id: 'gustavo', sessionId: 'demo-gustavo', agentName: 'Gustavo', agentRole: 'Rotina e Metas', projectName: PROJECT, model: MODEL },
  { id: 'bernardo', sessionId: 'demo-bernardo', agentName: 'Professor Bernardo', agentRole: 'Escola', projectName: PROJECT, model: MODEL },
  { id: 'pedro', sessionId: 'demo-pedro', agentName: 'Senhor Pedro', agentRole: 'Mercado de ações', projectName: PROJECT, model: MODEL },
  { id: 'marta', sessionId: 'demo-marta', agentName: 'Marta', agentRole: 'Candidaturas · CV', projectName: PROJECT, model: MODEL },
  { id: 'vitinho', sessionId: 'demo-vitinho', agentName: 'Vitinho', agentRole: 'Vinted', projectName: PROJECT, model: MODEL },
];

/** Mulberry32: tiny, fast, seedable PRNG (kept for tests/tools). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SLICE_MS = 500;
const MAX_CATCH_UP_MS = 2_000;

export class DemoSimulator {
  readonly engine: OfficeEngine;
  private clock: number;
  private readonly sink?: DemoSink;
  private readonly tickMs: number;
  private pending: { at: number; run: () => void }[] = [];
  private unsubscribe: (() => void) | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private lastWall = 0;

  constructor(opts: DemoOptions = {}) {
    this.clock = opts.startTime ?? Date.now();
    this.sink = opts.sink;
    this.tickMs = opts.tickMs ?? 500;
    this.engine = new OfficeEngine(DEMO_ENGINE_OPTIONS, () => this.clock);
    if (this.sink) {
      const sink = this.sink;
      this.unsubscribe = this.engine.subscribe((c: EngineChange) => {
        if (c.type === 'agent.upsert') sink.upsertAgent(c.agent);
        else if (c.type === 'agent.remove') sink.removeAgent(c.key);
        else sink.pushActivity(c.entry);
      });
      sink.applySnapshot(this.engine.snapshot());
    }
    this.bootstrap();
  }

  get now(): number {
    return this.clock;
  }

  start(): void {
    if (this.interval) return;
    this.lastWall = Date.now();
    this.interval = setInterval(() => {
      const wall = Date.now();
      const delta = wall - this.lastWall;
      this.lastWall = wall;
      if (delta > MAX_CATCH_UP_MS) {
        this.clock += delta - this.tickMs;
        for (const item of this.pending) item.at += delta - this.tickMs;
        this.step(this.tickMs);
      } else {
        this.step(delta);
      }
    }, this.tickMs);
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  dispose(): void {
    this.stop();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pending = [];
  }

  get isRunning(): boolean {
    return this.interval !== null;
  }

  step(ms: number): void {
    const target = this.clock + Math.max(0, ms);
    while (this.clock < target) {
      const sliceEnd = Math.min(target, this.clock + SLICE_MS);
      const due = this.pending.filter((p) => p.at <= sliceEnd).sort((a, b) => a.at - b.at);
      this.pending = this.pending.filter((p) => p.at > sliceEnd);
      for (const item of due) {
        if (item.at > this.clock) this.clock = item.at;
        item.run();
      }
      this.clock = sliceEnd;
      this.engine.tick(this.clock);
    }
  }

  private emit(p: DemoProfile, kind: NormalizedEvent['kind'], extra: Partial<NormalizedEvent> = {}): void {
    const ev: NormalizedEvent = {
      provider: 'demo',
      kind,
      ts: this.clock,
      sessionId: p.sessionId,
      projectName: p.projectName,
      projectPath: `~/projects/${p.projectName}`,
      simulated: true,
      agentName: p.agentName,
      agentRole: p.agentRole,
      model: p.model,
      ...extra,
    };
    this.engine.ingest(ev);
  }

  /** Os agentes só entram no escritório e ficam em repouso. Nenhuma tarefa arranca sozinha. */
  private bootstrap(): void {
    DEMO_PROFILES.forEach((p, i) => {
      this.pending.push({ at: this.clock + 50 + i * 180, run: () => this.emit(p, 'session.start', { reason: 'startup' }) });
    });
  }

  /** Põe o agente a trabalhar numa tarefa REAL (título dado por quem chama). */
  startWork(agentId: DemoProfile['id'], title: string): void {
    const p = DEMO_PROFILES.find((x) => x.id === agentId);
    if (!p) return;
    this.emit(p, 'task.created', { detail: title });
    this.emit(p, 'prompt.submit');
  }

  /** Termina a tarefa: o agente vai à sala de reuniões reportar ao Alfredo. */
  finishWork(agentId: DemoProfile['id'], title?: string): void {
    const p = DEMO_PROFILES.find((x) => x.id === agentId);
    if (!p) return;
    this.emit(p, 'task.completed', title ? { detail: title } : {});
    this.emit(p, 'turn.stop');
  }
}
