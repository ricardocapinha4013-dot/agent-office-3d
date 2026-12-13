/**
 * Path router (Vercel SPA rewrites send all routes to index.html).
 *   /office           -> 3D office
 *   /office?demo=1    -> force demo mode
 *   /                 -> landing
 * Redirects legacy #/office to /office.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { translate } from './i18n/index.ts';
import { useOfficeStore, type DataMode } from './state/store.ts';

const Landing = lazy(() => import('./landing/Landing.tsx'));
const OfficeApp = lazy(() => import('./app/OfficeApp.tsx'));

export interface Route {
  name: 'landing' | 'office';
  mode: DataMode;
  anchor: string | null;
}

export const IS_PAGES_BUILD = __DEPLOY_TARGET__ === 'pages';

export function parseLocation(pathname: string, search: string, hash: string): Route {
  const path = pathname.replace(/\/+$/, '') || '/';
  const hashBody = hash.replace(/^#/, '');
  if (hashBody.startsWith('/office') || hashBody.startsWith('office')) {
    const q = hashBody.includes('?') ? hashBody.split('?')[1] : search.replace(/^\?/, '');
    const params = new URLSearchParams(q);
    const forcedDemo = params.get('demo') === '1' || params.get('mode') === 'demo';
    return { name: 'office', mode: IS_PAGES_BUILD || forcedDemo ? 'demo' : 'live', anchor: null };
  }
  if (path === '/office' || path.endsWith('/office')) {
    const params = new URLSearchParams(search.replace(/^\?/, ''));
    const forcedDemo = params.get('demo') === '1' || params.get('mode') === 'demo';
    return { name: 'office', mode: IS_PAGES_BUILD || forcedDemo ? 'demo' : 'live', anchor: null };
  }
  const anchor = hashBody && !hashBody.startsWith('/') ? hashBody : null;
  return { name: 'landing', mode: 'demo', anchor };
}

export function parseHash(hash: string): Route {
  return parseLocation('/', '', hash);
}

export function goToOffice(mode: DataMode = IS_PAGES_BUILD ? 'demo' : 'live'): void {
  const url = mode === 'demo' ? '/office?demo=1' : '/office';
  window.history.pushState({}, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function goToLanding(anchor?: string): void {
  const url = anchor ? `/#${anchor}` : '/';
  window.history.pushState({}, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function Splash() {
  const locale = useOfficeStore((s) => s.settings.locale);
  return (
    <div className="grid h-dvh place-items-center bg-ink-950 font-mono text-sm text-ink-300">
      <span>
        <span className="text-brand">&gt;</span> {translate(locale, 'app.splash.loading')}
        <span className="animate-pulse">_</span>
      </span>
    </div>
  );
}

export function Router() {
  const [route, setRoute] = useState<Route>(() =>
    parseLocation(window.location.pathname, window.location.search, window.location.hash),
  );

  useEffect(() => {
    const h = window.location.hash.replace(/^#/, '');
    if (h.startsWith('/office') || h.startsWith('office')) {
      const q = h.includes('?') ? h.slice(h.indexOf('?')) : '';
      window.history.replaceState({}, '', `/office${q}`);
      setRoute(parseLocation('/office', q, ''));
    }
  }, []);

  useEffect(() => {
    const onChange = () =>
      setRoute(parseLocation(window.location.pathname, window.location.search, window.location.hash));
    window.addEventListener('popstate', onChange);
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('popstate', onChange);
      window.removeEventListener('hashchange', onChange);
    };
  }, []);

  useEffect(() => {
    if (route.name === 'landing' && route.anchor) {
      document.getElementById(route.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (route.name === 'landing') {
      window.scrollTo({ top: 0 });
    }
  }, [route]);

  return (
    <Suspense fallback={<Splash />}>
      {route.name === 'office' ? <OfficeApp key={route.mode} mode={route.mode} /> : <Landing />}
    </Suspense>
  );
}
