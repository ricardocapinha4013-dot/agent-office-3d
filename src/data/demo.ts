/**
 * Kapinha office — 6 agentes. Em repouso até haver tarefa real (sem ciclo automático):
 *   Alfredo (Manager), Gustavo (Rotina e Metas), Professor Bernardo (Escola),
 *   Senhor Pedro (Mercado), Marta (Candidaturas), Vitin (Vinted).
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
  id: 'alfredo' | 'gustavo' | 'bernardo' | 'pedro' | 'marta' | 'vitin';
  sessionId: string;
  agentName: string;
  agentRole: string;
  projectName: string;
  model: string;
  tasks: string[];
  tools: string[];
  permissionTools: string[];
}

export const DEMO_PROFILES: readonly DemoProfile[] = [
  {
    id: 'alfredo',
    sessionId: 'demo-alfredo',
    agentName: 'Alfredo',
    agentRole: 'Manager · mão direita',
    projectName: 'escritorio-kapinha',
    model: 'kapinha',
    tasks: ['Dividir meta mensal pelos agentes', 'Preparar Relatório do dia', 'Atualizar Fila de trabalho', 'Rever prioridades (dinheiro → escola → resto)', 'Confirmar ações pendentes com Kapinha'],
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Bash'],
    permissionTools: ['Write', 'Bash'],
  },
  {
    id: 'gustavo',
    sessionId: 'demo-gustavo',
    agentName: 'Gustavo',
    agentRole: 'Rotina e Metas',
    projectName: 'escritorio-kapinha',
    model: 'kapinha',
    tasks: ['Gerar Plano de Hoje (checklist)', 'Encaixar blocos de estudo e Vinted', 'Marcar horas livres (sem aulas)', 'Rever meta do mês 300€', 'Preparar rotina de amanhã'],
    tools: ['Read', 'Edit', 'Write', 'Grep'],
    permissionTools: ['Write'],
  },
  {
    id: 'bernardo',
    sessionId: 'demo-bernardo',
    agentName: 'Professor Bernardo',
    agentRole: 'Escola',
    projectName: 'escritorio-kapinha',
    model: 'kapinha',
    tasks: ['Avançar trabalho Marketing e IA (entrega terça)', 'Organizar prazos da semana', 'Plano de estudo fora das aulas', 'Listar entregas do Google Classroom', 'Relembrar matérias da semana'],
    tools: ['Read', 'Edit', 'Write', 'Grep', 'Glob'],
    permissionTools: ['Write'],
  },
  {
    id: 'pedro',
    sessionId: 'demo-pedro',
    agentName: 'Senhor Pedro',
    agentRole: 'Mercado · analyst',
    projectName: 'escritorio-kapinha',
    model: 'kapinha',
    tasks: ['Resumo de mercado (BTC, NVDA, ouro)', 'Notícias a observar (sem buy/sell)', 'Marcar níveis e datas relevantes', 'Separar hype de factos', 'Preparar briefing para Alfredo'],
    tools: ['Read', 'WebSearch', 'Grep', 'Write'],
    permissionTools: ['WebSearch'],
  },
  {
    id: 'marta',
    sessionId: 'demo-marta',
    agentName: 'Marta',
    agentRole: 'Candidaturas · CV',
    projectName: 'escritorio-kapinha',
    model: 'kapinha',
    tasks: ['Preparar mensagem de candidatura', 'Adaptar CV a loja de retalho', 'Lista de lojas em Lisboa', 'Rascunho de follow-up', 'Aguardar autorização do Kapinha para enviar'],
    tools: ['Read', 'Edit', 'Write', 'Grep'],
    permissionTools: ['Write'],
  },
  {
    id: 'vitin',
    sessionId: 'demo-vitin',
    agentName: 'Vitin',
    agentRole: 'Vinted',
    projectName: 'escritorio-kapinha',
    model: 'kapinha',
    tasks: ['Calcular custo real (artigo+envio+taxas+IVA)', 'Atualizar stock e margem', 'Listar artigos a publicar', 'Ver vendas da semana', 'Sinalizar quando falta stock (sem inventar números)'],
    tools: ['Read', 'Edit', 'Write', 'Bash', 'Grep'],
    permissionTools: ['Write', 'Bash'],
  },
];

const EXPLORE_TASKS = ['Mapear notícias do dia', 'Separar fontes fiáveis', 'Listar riscos de hype'];
const TURN_ERROR_KINDS = ['api_error', 'rate_limit', 'overloaded'];

const TOOL_DURATION: Record<string, [number, number]> = {
  Read: [400, 1200],
  Edit: [800, 2000],
  Write: [900, 2200],
  Bash: [1500, 4500],
  Grep: [300, 900],
  Glob: [300, 800],
  WebSearch: [2000, 4000],
};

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

interface Scheduled {
  at: number;
  seq: number;
  run: () => void;
}

class Timeline {
  constructor(public t: number, private readonly push: (at: number, run: () => void) => void) {}
  wait(ms: number): this {
    this.t += Math.max(0, Math.round(ms));
    return this;
  }
  do(run: () => void): this {
    this.push(this.t, run);
    return this;
  }
}

const SLICE_MS = 500;
const MAX_CATCH_UP_MS = 2_000;

export class DemoSimulator {
  readonly engine: OfficeEngine;
  private clock: number;
  private readonly rand: () => number;
  private readonly sink?: DemoSink;
  private readonly tickMs: number;
  private queue: Scheduled[] = [];
  private seq = 0;
  private toolSeq = 0;
  private subagentSeq = 0;
  private lastTask = new Map<string, string>();
  private unsubscribe: (() => void) | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private lastWall = 0;

  constructor(opts: DemoOptions = {}) {
    this.clock = opts.startTime ?? Date.now();
    this.rand = mulberry32(opts.seed ?? 0x0ff1ce);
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
        this.pause(delta - this.tickMs);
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
    this.queue = [];
  }

  get isRunning(): boolean {
    return this.interval !== null;
  }

  step(ms: number): void {
    const target = this.clock + Math.max(0, ms);
    while (this.clock < target) {
      const sliceEnd = Math.min(target, this.clock + SLICE_MS);
      for (;;) {
        const next = this.peek();
        if (!next || next.at > sliceEnd) break;
        this.queue.shift();
        if (next.at > this.clock) this.clock = next.at;
        next.run();
      }
      this.clock = sliceEnd;
      this.engine.tick(this.clock);
    }
    if (ms <= 0) {
      for (let next = this.peek(); next && next.at <= this.clock; next = this.peek()) {
        this.queue.shift();
        next.run();
      }
    }
  }

  private pause(ms: number): void {
    if (ms <= 0) return;
    this.clock += ms;
    for (const s of this.queue) s.at += ms;
  }

  private peek(): Scheduled | undefined {
    return this.queue[0];
  }

  private schedule = (at: number, run: () => void): void => {
    const item: Scheduled = { at, seq: this.seq++, run };
    let i = this.queue.length;
    while (i > 0 && (this.queue[i - 1].at > at || (this.queue[i - 1].at === at && this.queue[i - 1].seq > item.seq))) i--;
    this.queue.splice(i, 0, item);
  };

  private range(min: number, max: number): number {
    return min + this.rand() * (max - min);
  }

  private int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rand() * items.length) % items.length];
  }

  private emit(p: DemoProfile, kind: NormalizedEvent['kind'], extra: Partial<NormalizedEvent> = {}): void {
    const sub = extra.agentId !== undefined;
    const ev: NormalizedEvent = {
      provider: 'demo',
      kind,
      ts: this.clock,
      sessionId: p.sessionId,
      projectName: p.projectName,
      projectPath: `~/projects/${p.projectName}`,
      simulated: true,
      ...(sub ? {} : { agentName: p.agentName, agentRole: p.agentRole, model: p.model }),
      ...extra,
    };
    this.engine.ingest(ev);
  }

  private bootstrap(): void {
    // Em repouso: só entram no escritório. NÃO arrancam tarefas sozinhos.
    DEMO_PROFILES.forEach((p, i) => {
      const tl = new Timeline(this.clock + 50 + i * 180, this.schedule);
      tl.do(() => this.emit(p, 'session.start', { reason: 'startup' }));
    });
  }

  /** Arranca um ciclo de trabalho para um agente (quando há tarefa real do Kapinha). */
  startWork(agentId: DemoProfile['id']): void {
    const p = DEMO_PROFILES.find((x) => x.id === agentId);
    if (!p) return;
    this.planCycle(p);
  }

  private toolCall(tl: Timeline, p: DemoProfile, tool: string, agentId?: string): void {
    const toolUseId = `demo-tool-${++this.toolSeq}`;
    const [min, max] = TOOL_DURATION[tool] ?? [600, 1500];
    tl.do(() => this.emit(p, 'tool.start', { toolName: tool, toolUseId, agentId }));
    tl.wait(this.range(min, max));
    tl.do(() => this.emit(p, 'tool.end', { toolName: tool, toolUseId, agentId }));
  }

  private planCycle(p: DemoProfile): void {
    const tl = new Timeline(this.clock, this.schedule);
    const previous = this.lastTask.get(p.id);
    let task = this.pick(p.tasks);
    if (task === previous) task = p.tasks[(p.tasks.indexOf(task) + 1) % p.tasks.length];
    this.lastTask.set(p.id, task);

    tl.do(() => this.emit(p, 'task.created', { detail: task }));
    tl.wait(this.range(200, 600)).do(() => this.emit(p, 'prompt.submit'));

    const steps = this.int(4, 7);
    const permissionAt = this.rand() < 0.5 ? this.int(1, steps - 1) : -1;
    let subagentAt = p.id === 'pedro' && this.rand() < 0.35 ? this.int(1, steps - 1) : -1;
    let failureAt = p.id === 'marta' && this.rand() < 0.25 ? this.int(1, steps - 1) : -1;
    if (subagentAt === permissionAt) subagentAt = -1;
    if (failureAt === permissionAt) failureAt = -1;

    for (let i = 0; i < steps; i++) {
      tl.wait(this.range(400, 1500));
      if (i === permissionAt) {
        const tool = this.pick(p.permissionTools);
        if (this.rand() < 0.5) tl.do(() => this.emit(p, 'notification', { notificationType: 'permission_prompt' }));
        else tl.do(() => this.emit(p, 'permission.request', { toolName: tool }));
        tl.wait(this.range(2500, 5500));
        if (this.rand() < 0.15) {
          tl.do(() => this.emit(p, 'permission.denied', { toolName: tool }));
          tl.wait(this.range(600, 1200));
          continue;
        }
        this.toolCall(tl, p, tool);
      } else if (i === subagentAt) {
        this.spawnExplore(tl, p);
      } else if (i === failureAt) {
        const toolUseId = `demo-tool-${++this.toolSeq}`;
        tl.do(() => this.emit(p, 'tool.start', { toolName: 'Bash', toolUseId }));
        tl.wait(this.range(1500, 3000));
        tl.do(() => this.emit(p, 'tool.error', { toolName: 'Bash', toolUseId, errorKind: 'exit_code' }));
        tl.wait(this.range(600, 1400));
        this.toolCall(tl, p, 'Read');
        tl.wait(this.range(300, 900));
        this.toolCall(tl, p, 'Edit');
      } else {
        this.toolCall(tl, p, this.pick(p.tools));
      }
    }

    tl.wait(this.range(400, 1000));
    let rest: number;
    if (this.rand() < 0.05) {
      const errorKind = this.pick(TURN_ERROR_KINDS);
      tl.do(() => this.emit(p, 'turn.error', { errorKind }));
      rest = this.range(5000, 9000);
    } else {
      tl.do(() => this.emit(p, 'task.completed', { detail: task }));
      tl.wait(150).do(() => this.emit(p, 'turn.stop'));
      rest = this.range(7000, 14000);
    }
    // NÃO volta a planCycle sozinho — fica em repouso até nova ordem
  }

  private spawnExplore(tl: Timeline, p: DemoProfile): void {
    const agentId = `explore-${++this.subagentSeq}`;
    const detail = this.pick(EXPLORE_TASKS);
    const toolUseId = `demo-tool-${++this.toolSeq}`;
    tl.do(() => this.emit(p, 'tool.start', { toolName: 'Agent', toolUseId, subagentType: 'Explore', detail }));
    tl.wait(this.range(200, 500)).do(() => this.emit(p, 'subagent.start', { agentId, agentType: 'Explore' }));
    const calls = this.int(3, 5);
    for (let i = 0; i < calls; i++) {
      tl.wait(this.range(300, 900));
      this.toolCall(tl, p, this.pick(['Read', 'Grep', 'Glob', 'Read']), agentId);
    }
    tl.wait(this.range(400, 900)).do(() => this.emit(p, 'subagent.stop', { agentId, agentType: 'Explore' }));
    tl.wait(this.range(200, 500)).do(() => this.emit(p, 'tool.end', { toolName: 'Agent', toolUseId }));
  }
}
