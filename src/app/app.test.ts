import { describe, expect, it } from 'vitest';
import type { AgentSnapshot, NormalizedEventKind } from '../../shared/protocol.ts';
import { appMessages } from '../i18n/app.ts';
import { commonMessages } from '../i18n/common.ts';
import { activityText, formatAgo, formatClock, formatElapsed, labelFor, reasonLabel, secondsUntil, type Lookup, type TFn } from './format.ts';
import { activityMatches, filterOptions, groupAgents } from './grouping.ts';
import { shortcutFor } from './useKeyboardShortcuts.ts';

type Locale = 'en' | 'pt-BR';
const dict = (l: Locale) => ({ ...commonMessages[l], ...appMessages[l] });
const makeT =
  (l: Locale): TFn =>
  (key, params) => {
    const raw = dict(l)[key] ?? dict('en')[key] ?? key;
    return params ? raw.replace(/\{(\w+)\}/g, (_, n: string) => (params[n] !== undefined ? String(params[n]) : `{${n}}`)) : raw;
  };
const lookup: Lookup = (key) => dict('en')[key];
const tEn = makeT('en');
const tPt = makeT('pt-BR');

const KINDS: NormalizedEventKind[] = [
  'session.start', 'session.end', 'prompt.submit', 'tool.start', 'tool.end', 'tool.error',
  'permission.request', 'permission.denied', 'notification', 'turn.stop', 'turn.error',
  'subagent.start', 'subagent.stop', 'compact', 'task.created', 'task.completed',
];

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('i18n (app dictionary)', () => {
  it('has the same keys and placeholders in en and pt-BR', () => {
    const en = appMessages.en;
    const pt = appMessages['pt-BR'];
    expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort());
    for (const k of Object.keys(en)) expect(placeholders(pt[k]), k).toEqual(placeholders(en[k]));
  });

  it('has an activity template for every NormalizedEventKind', () => {
    for (const k of KINDS) expect(appMessages.en[`activity.${k}`], k).toBeDefined();
  });

  it('defines every key referenced by the app shell', () => {
    const sources = import.meta.glob(['./*.tsx', './*.ts', '!./*.test.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(8);
    const all = { ...commonMessages.en, ...appMessages.en };
    const missing: string[] = [];
    let checked = 0;
    for (const [file, src] of Object.entries(sources)) {
      for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z][\w.-]*)'/g)) {
        checked++;
        if (!(m[1] in all)) missing.push(`${file}: ${m[1]}`);
      }
      for (const m of src.matchAll(/\['[^']*',\s*'(app\.[\w.]+)'\]/g)) {
        checked++;
        if (!(m[1] in all)) missing.push(`${file}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });
});

describe('activityText', () => {
  it('renders templates with tool params', () => {
    expect(activityText(tEn, lookup, { kind: 'tool.start', messageKey: 'activity.tool.start', params: { tool: 'Read' } })).toBe('Using Read');
    expect(activityText(tPt, lookup, { kind: 'tool.start', messageKey: 'activity.tool.start', params: { tool: 'Read' } })).toBe('A usar Read');
  });

  it('appends optional detail / type / reason without leaking placeholders', () => {
    expect(
      activityText(tEn, lookup, { kind: 'tool.start', messageKey: 'activity.tool.start', params: { tool: 'Agent', detail: 'Map orders' } }),
    ).toBe('Using Agent — Map orders');
    expect(activityText(tEn, lookup, { kind: 'subagent.start', messageKey: 'activity.subagent.start', params: { type: 'Explore' } })).toBe(
      'Subagent started (Explore)',
    );
    expect(activityText(tEn, lookup, { kind: 'session.start', messageKey: 'activity.session.start', params: { reason: 'resume' } })).toBe(
      'Session started (resumed)',
    );
    expect(activityText(tEn, lookup, { kind: 'turn.error', messageKey: 'activity.turn.error', params: { reason: 'rate_limit' } })).toBe(
      'Turn failed (rate limit)',
    );
    expect(activityText(tEn, lookup, { kind: 'task.created', messageKey: 'activity.task.created' })).toBe('New task');
    expect(activityText(tEn, lookup, { kind: 'tool.start', messageKey: 'activity.tool.start' })).toBe('Using a tool');
    for (const kind of KINDS) {
      const text = activityText(tPt, lookup, { kind, messageKey: `activity.${kind}` });
      expect(text, kind).not.toMatch(/\{\w+\}/);
    }
  });

  it('handles interrupts, notifications and unknown keys', () => {
    expect(
      activityText(tEn, lookup, { kind: 'tool.error', messageKey: 'activity.tool.error', params: { tool: 'Bash', reason: 'interrupt' } }),
    ).toBe('Bash interrupted');
    expect(
      activityText(tEn, lookup, { kind: 'notification', messageKey: 'activity.notification', params: { type: 'permission_prompt' } }),
    ).toBe('Needs permission');
    expect(activityText(tEn, lookup, { kind: 'notification', messageKey: 'activity.notification', params: { type: 'custom_x' } })).toBe(
      'Notification: custom_x',
    );
    expect(activityText(tEn, lookup, { kind: 'permission.request', messageKey: 'activity.permission.request' })).toBe('Asking permission');
    expect(activityText(tEn, lookup, { kind: 'compact', messageKey: 'activity.future.kind' })).toBe('Event: compact');
  });
});

describe('format helpers', () => {
  it('formats clock and elapsed times', () => {
    const d = new Date(2026, 0, 2, 3, 4, 5).getTime();
    expect(formatClock(d)).toBe('03:04:05');
    expect(formatElapsed(5_400)).toBe('5s');
    expect(formatElapsed(3 * 60_000)).toBe('3m');
    expect(formatElapsed(2 * 3_600_000)).toBe('2h');
    expect(formatElapsed(50 * 3_600_000)).toBe('2d');
    expect(formatAgo(tEn, 1000, 1500)).toBe('just now');
    expect(formatAgo(tPt, 0, 65_000)).toBe('há 1m');
    expect(secondsUntil(10_500, 9_000)).toBe(2);
    expect(secondsUntil(undefined, 9_000)).toBe(0);
  });

  it('labels reasons with raw fallback', () => {
    expect(reasonLabel(tEn, lookup, 'tool.start')).toBe('tool');
    expect(reasonLabel(tEn, lookup, 'brand.new')).toBe('brand.new');
    expect(reasonLabel(tEn, lookup, undefined)).toBeNull();
    expect(labelFor(tPt, lookup, 'errorKind', 'rate_limit')).toBe('rate limit');
    expect(labelFor(tPt, lookup, 'errorKind', 'weird')).toBe('weird');
  });
});

function agent(over: Partial<AgentSnapshot> & Pick<AgentSnapshot, 'key' | 'sessionId'>): AgentSnapshot {
  return {
    provider: 'claude-code',
    kind: 'main',
    shortId: 'x',
    name: 'Ada',
    color: '#77DD77',
    deskIndex: 0,
    state: 'working',
    stateSince: 0,
    createdAt: 0,
    lastEventAt: 0,
    toolCount: 0,
    errorCount: 0,
    recent: [],
    simulated: false,
    ...over,
  };
}

describe('grouping', () => {
  const agents = [
    agent({ key: 'c:s1', sessionId: 's1', name: 'Zed', projectName: 'shop' }),
    agent({ key: 'c:s1:a', sessionId: 's1', kind: 'subagent', parentKey: 'c:s1', name: 'Sub B', projectName: 'shop', createdAt: 2 }),
    agent({ key: 'c:s1:b', sessionId: 's1', kind: 'subagent', parentKey: 'c:s1', name: 'Sub A', projectName: 'shop', createdAt: 1 }),
    agent({ key: 'c:s2', sessionId: 's2', name: 'Amy', projectName: 'shop' }),
    agent({ key: 'c:s3', sessionId: 's3', name: 'Bob', projectName: 'api' }),
    agent({ key: 'c:s4', sessionId: 's4', name: 'Nil' }),
  ];

  it('groups by project then session with nested subagents', () => {
    const g = groupAgents(agents, { project: null, session: null });
    expect(g.map((p) => p.project)).toEqual(['api', 'shop', null]);
    const shop = g[1];
    expect(shop.agentCount).toBe(4);
    expect(shop.sessions.map((s) => s.main?.name)).toEqual(['Amy', 'Zed']);
    expect(shop.sessions[1].subagents.map((s) => s.name)).toEqual(['Sub A', 'Sub B']);
  });

  it('applies filters', () => {
    expect(groupAgents(agents, { project: 'api', session: null }).map((p) => p.project)).toEqual(['api']);
    const bySession = groupAgents(agents, { project: null, session: 's1' });
    expect(bySession).toHaveLength(1);
    expect(bySession[0].sessions[0].subagents).toHaveLength(2);
    expect(groupAgents(agents, { project: 'nope', session: null })).toEqual([]);
  });

  it('builds filter options from present agents', () => {
    const o = filterOptions(agents, { project: null, session: null });
    expect(o.projects.map((p) => p.value)).toEqual(['api', 'shop']);
    expect(o.sessions.map((s) => s.value).sort()).toEqual(['s1', 's2', 's3', 's4']);
    const scoped = filterOptions(agents, { project: 'api', session: 'gone-session' });
    expect(scoped.sessions.map((s) => s.value).sort()).toEqual(['gone-session', 's3']);
  });

  it('filters activity entries', () => {
    const e = { id: '1', ts: 0, agentKey: 'c:s1', agentName: 'Zed', sessionId: 's1', projectName: 'shop', kind: 'tool.start', level: 'info', messageKey: 'activity.tool.start' } as const;
    expect(activityMatches(e, { project: 'shop', session: null })).toBe(true);
    expect(activityMatches(e, { project: 'api', session: null })).toBe(false);
    expect(activityMatches(e, { project: null, session: 's2' })).toBe(false);
  });
});

describe('keyboard shortcuts', () => {
  const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) =>
    shortcutFor({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods });

  it('maps keys to actions', () => {
    expect(k('r')).toBe('reset');
    expect(k('R')).toBe('reset');
    expect(k('+')).toBe('zoomIn');
    expect(k('=')).toBe('zoomIn');
    expect(k('-')).toBe('zoomOut');
    expect(k('q')).toBe('rotateLeft');
    expect(k('E')).toBe('rotateRight');
    expect(k('ArrowLeft')).toBe('panLeft');
    expect(k('ArrowDown')).toBe('panDown');
    expect(k('f')).toBe('fullscreen');
    expect(k('[')).toBe('sidebar');
    expect(k('Escape')).toBe('escape');
    expect(k('x')).toBeNull();
  });

  it('ignores modified keys (browser shortcuts)', () => {
    expect(k('r', { ctrlKey: true })).toBeNull();
    expect(k('f', { metaKey: true })).toBeNull();
    expect(k('-', { ctrlKey: true })).toBeNull();
  });
});
