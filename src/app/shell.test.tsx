// @vitest-environment jsdom
/**
 * App shell behaviour that only shows up when components are wired to the store:
 * detail panel Focus/Follow, sidebar row click/double-click, stale-data hint in live mode.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSnapshot } from '../../shared/protocol.ts';
import { useOfficeStore } from '../state/store.ts';
import { DetailPanel } from './DetailPanel.tsx';
import { isStaleLive } from './hooks.ts';
import { Sidebar } from './Sidebar.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

let container: HTMLDivElement;
let root: Root;

function render(node: React.ReactNode) {
  act(() => root.render(node));
}

function button(text: string): HTMLButtonElement {
  const b = [...container.querySelectorAll('button')].find((el) => el.textContent?.includes(text));
  if (!b) throw new Error(`button "${text}" not found`);
  return b;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const s = useOfficeStore.getState();
  s.clearAll();
  s.updateSettings({ locale: 'en' });
  s.setConnection({ mode: 'live', status: 'open', attempts: 0, providers: [] });
  useOfficeStore.setState({ cameraCommand: null });
  s.upsertAgent(agent({ key: 'c:s1', sessionId: 's1', name: 'Ada', projectName: 'shop' }));
  s.upsertAgent(agent({ key: 'c:s2', sessionId: 's2', name: 'Bob', projectName: 'shop' }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('isStaleLive', () => {
  it('is true only in live mode, with agents, while not connected', () => {
    expect(isStaleLive({ mode: 'live', status: 'reconnecting' }, 2)).toBe(true);
    expect(isStaleLive({ mode: 'live', status: 'offline' }, 1)).toBe(true);
    expect(isStaleLive({ mode: 'live', status: 'open' }, 2)).toBe(false);
    expect(isStaleLive({ mode: 'live', status: 'offline' }, 0)).toBe(false);
    expect(isStaleLive({ mode: 'demo', status: 'offline' }, 3)).toBe(false);
  });
});

describe('DetailPanel', () => {
  it('Focus sends a one-shot camera focus command without enabling follow', () => {
    useOfficeStore.getState().select('c:s1');
    render(<DetailPanel onClose={() => {}} />);
    act(() => button('Focus').click());
    const s = useOfficeStore.getState();
    expect(s.cameraCommand).toMatchObject({ type: 'focus', key: 'c:s1' });
    expect(s.followKey).toBeNull();
  });

  it('Focus releases a follow on a different agent so the camera is not pulled back', () => {
    const s = useOfficeStore.getState();
    s.follow('c:s2');
    s.select('c:s1');
    render(<DetailPanel onClose={() => {}} />);
    act(() => button('Focus').click());
    expect(useOfficeStore.getState().followKey).toBeNull();
    expect(useOfficeStore.getState().cameraCommand).toMatchObject({ type: 'focus', key: 'c:s1' });
  });

  it('Follow toggles follow mode for the selected agent', () => {
    useOfficeStore.getState().select('c:s1');
    render(<DetailPanel onClose={() => {}} />);
    act(() => button('Follow with camera').click());
    expect(useOfficeStore.getState().followKey).toBe('c:s1');
    act(() => button('Following').click());
    expect(useOfficeStore.getState().followKey).toBeNull();
  });

  it('shows the stale hint when the live connection is lost', () => {
    useOfficeStore.getState().select('c:s1');
    render(<DetailPanel onClose={() => {}} />);
    expect(container.textContent).not.toContain('showing last known state');
    act(() => useOfficeStore.getState().setConnection({ status: 'reconnecting' }));
    expect(container.textContent).toContain('Offline — last known state');
  });
});

describe('Sidebar', () => {
  const rowFor = (name: string) => {
    const row = [...container.querySelectorAll<HTMLButtonElement>('button[aria-current], button[title^="Click to inspect"]')].find((b) =>
      b.textContent?.includes(name),
    );
    if (!row) throw new Error(`row ${name} not found`);
    return row;
  };

  it('single click selects, double click follows', () => {
    render(<Sidebar mode="live" open docked onClose={() => {}} />);
    act(() => rowFor('Ada').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
    expect(useOfficeStore.getState().selectedKey).toBe('c:s1');
    expect(useOfficeStore.getState().followKey).toBeNull();
    act(() => rowFor('Bob').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 })));
    expect(useOfficeStore.getState().selectedKey).toBe('c:s2');
    expect(useOfficeStore.getState().followKey).toBe('c:s2');
  });

  it('drawer: closes after a single click, but still lets a double click follow', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<Sidebar mode="live" open docked={false} onClose={onClose} />);
    act(() => rowFor('Ada').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      rowFor('Ada').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      rowFor('Ada').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    });
    expect(useOfficeStore.getState().followKey).toBe('c:s1');
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows a non-blocking stale hint in live mode when offline with agents', () => {
    render(<Sidebar mode="live" open docked onClose={() => {}} />);
    expect(container.textContent).not.toContain('showing last known state');
    act(() => useOfficeStore.getState().setConnection({ status: 'offline' }));
    expect(container.textContent).toContain('Offline — last known state');
    // The agents are still listed (non-blocking).
    expect(container.textContent).toContain('Ada');
    act(() => useOfficeStore.getState().setConnection({ status: 'open' }));
    expect(container.textContent).not.toContain('showing last known state');
  });

  it('never shows the stale hint in demo mode', () => {
    useOfficeStore.getState().setConnection({ mode: 'demo', status: 'offline' });
    render(<Sidebar mode="demo" open docked onClose={() => {}} />);
    expect(container.textContent).not.toContain('showing last known state');
  });
});
