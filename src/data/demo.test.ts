import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEntry, AgentSnapshot, OfficeSnapshot } from '../../shared/protocol.ts';
import { DemoSimulator, DEMO_PROFILES, mulberry32, type DemoSink } from './demo.ts';

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const NAMES = ['Alfredo', 'Gustavo', 'Marta', 'Professor Bernardo', 'Senhor Pedro', 'Vitinho'];

function recordingSink() {
  const agents = new Map<string, AgentSnapshot>();
  const activity: ActivityEntry[] = [];
  const sink: DemoSink = {
    applySnapshot: (s: OfficeSnapshot) => {
      agents.clear();
      for (const a of s.agents) agents.set(a.key, a);
    },
    upsertAgent: (a) => agents.set(a.key, a),
    removeAgent: (k) => agents.delete(k),
    pushActivity: (e) => activity.unshift(e),
  };
  return { sink, agents, activity };
}

function mains(sim: DemoSimulator): AgentSnapshot[] {
  return sim.engine.snapshot().agents.filter((a) => a.kind === 'main');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Escritório Kapinha simulator', () => {
  it('shows the six Kapinha agents within a second, all at rest', () => {
    const sim = new DemoSimulator({ startTime: T0 });
    sim.step(1500);
    const m = mains(sim);
    expect(m).toHaveLength(6);
    expect(m.map((a) => a.name).sort()).toEqual([...NAMES].sort());
    expect(m.every((a) => a.state === 'available')).toBe(true);
    sim.dispose();
  });

  it('never invents work: nobody works, uses tools or fails without a real task', () => {
    const { sink, activity } = recordingSink();
    const sim = new DemoSimulator({ startTime: T0, sink });
    for (let i = 0; i < 30 * 60; i++) {
      sim.step(1000);
      expect(mains(sim)).toHaveLength(6);
    }
    for (const a of mains(sim)) {
      expect(a.state).toBe('available');
      expect(a.toolCount).toBe(0);
      expect(a.errorCount).toBe(0);
    }
    expect(activity.every((e) => e.kind === 'session.start')).toBe(true);
    sim.dispose();
  });

  it('works only on startWork() and reports on finishWork()', () => {
    const sim = new DemoSimulator({ startTime: T0 });
    sim.step(1500);
    sim.startWork('vitinho', 'Atualizar data de entrega da encomenda');
    const vit = () => mains(sim).find((a) => a.name === 'Vitinho')!;
    expect(vit().state).toBe('working');
    expect(vit().currentTask).toBe('Atualizar data de entrega da encomenda');
    // The others stay at rest.
    expect(mains(sim).filter((a) => a.name !== 'Vitinho').every((a) => a.state === 'available')).toBe(true);
    // Still working after a long time: no fake completion.
    sim.step(5 * 60_000);
    expect(vit().state).toBe('working');
    sim.finishWork('vitinho');
    expect(vit().state).toBe('done');
    sim.step(20_000);
    expect(vit().state).toBe('available');
    sim.dispose();
  });

  it('every agent is a simulated provider session with a stable session id', () => {
    const sim = new DemoSimulator({ startTime: T0 });
    sim.step(1500);
    expect(mains(sim).map((a) => a.sessionId).sort()).toEqual(DEMO_PROFILES.map((p) => p.sessionId).sort());
    expect(mains(sim).every((a) => a.provider === 'demo' && a.simulated)).toBe(true);
    sim.dispose();
  });

  it('drives itself from wall-clock timers and cleans them up', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const { sink, agents } = recordingSink();
    const sim = new DemoSimulator({ sink });
    sim.start();
    vi.advanceTimersByTime(1500);
    expect([...agents.values()].filter((a) => a.kind === 'main')).toHaveLength(6);
    sim.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the virtual clock aligned with wall time when ticks fire late', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const sim = new DemoSimulator();
    sim.start();
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(Date.now() + 700);
      vi.advanceTimersByTime(500);
    }
    expect(sim.now).toBe(Date.now());
    sim.dispose();
  });

  it('pauses (instead of resetting) after a long freeze', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const { sink, agents } = recordingSink();
    const sim = new DemoSimulator({ sink });
    sim.start();
    vi.advanceTimersByTime(5_000);
    const before = [...agents.values()].filter((a) => a.kind === 'main');
    expect(before).toHaveLength(6);
    const removed: string[] = [];
    const removeAgent = sink.removeAgent;
    sink.removeAgent = (k) => {
      removed.push(k);
      removeAgent(k);
    };
    vi.setSystemTime(Date.now() + 4 * 60 * 60_000);
    vi.advanceTimersByTime(500);
    expect(removed.filter((k) => before.some((a) => a.key === k))).toEqual([]);
    expect([...agents.values()].filter((a) => a.kind === 'main')).toHaveLength(6);
    expect(sim.now).toBe(Date.now());
    sim.dispose();
  });

  it('mulberry32 is seeded and uniform-ish', () => {
    const a = mulberry32(1);
    const b = mulberry32(1);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });
});
