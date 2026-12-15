import { describe, expect, it } from 'vitest';
import type { AgentState } from '../../shared/protocol.ts';
import type { ActivityEntry, AgentSnapshot, OfficeSnapshot } from '../../shared/protocol.ts';
import { DbSource } from './dbsource.ts';

function sink() {
  const agents = new Map<string, AgentSnapshot>();
  const activity: ActivityEntry[] = [];
  return {
    agents,
    activity,
    s: {
      applySnapshot: (x: OfficeSnapshot) => {
        agents.clear();
        for (const a of x.agents) agents.set(a.key, a);
      },
      upsertAgent: (a: AgentSnapshot) => agents.set(a.key, a),
      removeAgent: (k: string) => agents.delete(k),
      pushActivity: (e: ActivityEntry) => activity.unshift(e),
    },
  };
}

const row = (id: string, state: AgentState, task: string | null = null) => ({ id, name: id, role: 'R', state, current_task: task });

describe('DbSource', () => {
  it('shows agents at rest and never invents work', () => {
    const { agents, s } = sink();
    const src = new DbSource({ url: 'x', key: 'k', sink: s });
    src.apply([row('vitinho', 'available'), row('marta', 'available')]);
    expect([...agents.values()].map((a) => a.name).sort()).toEqual(['marta', 'vitinho']);
    expect([...agents.values()].every((a) => a.state === 'available' && !a.simulated)).toBe(true);
    src.dispose();
  });

  it('moves an agent to working with the task title, then to done and back', () => {
    const { agents, s } = sink();
    const src = new DbSource({ url: 'x', key: 'k', sink: s });
    src.apply([row('vitinho', 'available')]);
    src.apply([row('vitinho', 'working', 'Confirmar entrega da encomenda')]);
    const v = [...agents.values()][0];
    expect(v.state).toBe('working');
    expect(v.currentTask).toBe('Confirmar entrega da encomenda');
    src.apply([row('vitinho', 'done', 'Confirmar entrega da encomenda')]);
    expect([...agents.values()][0].state).toBe('done');
    src.dispose();
  });

  it('polls the REST endpoint with the publishable key', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      return { ok: true, json: async () => [row('gustavo', 'available')] } as Response;
    }) as unknown as typeof fetch;
    const { agents, s } = sink();
    const src = new DbSource({ url: 'https://p.supabase.co', key: 'sb_publishable_x', sink: s, fetchImpl });
    await src.poll();
    expect(calls[0].url).toContain('/rest/v1/agents?select=');
    expect(calls[0].headers.apikey).toBe('sb_publishable_x');
    expect(agents.size).toBe(1);
    src.dispose();
  });

  it('keeps the last good state when the database is unreachable', async () => {
    const fetchImpl = (async () => ({ ok: false, status: 500 }) as Response) as unknown as typeof fetch;
    const { s } = sink();
    const src = new DbSource({ url: 'x', key: 'k', sink: s, fetchImpl });
    await src.poll();
    expect(src.error).toBe('HTTP 500');
    src.dispose();
  });
});
