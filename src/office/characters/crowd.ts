/**
 * Crowd simulation for Kapinha office.
 * Alfredo (manager) stays in the meeting room.
 * working -> desk; done -> report to Alfredo; available -> wander (sofa, ping-pong, coffee, window).
 */
import type { AgentState } from '../../../shared/protocol.ts';
import { DESKS, DOOR, EXIT_SPOTS, PLACES, POIS, POI_BY_ID, PING_PONG_POIS, yawDir, type Poi, type PoiActivity, type Vec2 } from '../layout.ts';
import { findPath } from '../nav/astar.ts';
import type { NavGrid } from '../nav/grid.ts';
import { angleDelta, approach, clamp, hashString, mulberry32, pickWeighted, randRange } from '../util/random.ts';

export type Activity =
  | 'idle' | 'type' | 'laptop' | 'tap' | 'celebrate' | 'slump' | 'relax' | 'mug' | 'drink' | 'look' | 'read' | 'play' | 'puzzled';

export type Phase = 'entering' | 'rising' | 'walking' | 'settling' | 'idle' | 'exiting' | 'gone';

export interface Spot {
  id: string;
  x: number;
  z: number;
  yaw: number;
  seat: { x: number; z: number; y: number } | null;
  activity: Activity;
  res: string | null;
  dwell?: [number, number];
}

export interface CrowdAgent {
  key: string;
  state: AgentState;
  deskIndex: number;
}

export const WALK_SPEED = 1.35;
const ACCEL = 3.2;
const TURN_RATE = 9;
const SIT_TIME = 0.45;
const SEPARATION = 0.6;
const CELEBRATE_SECONDS = 3.2;
const LEAVE_TIMEOUT = 20;
const INITIAL_SNAP_WINDOW = 1.5;
const GHOST_OPACITY = 0.45;

export class AgentSim<T extends CrowdAgent = CrowdAgent> {
  readonly key: string;
  data: T;
  state: AgentState;
  deskIndex: number;
  readonly rng: () => number;
  readonly seed: number;
  x = DOOR.outside.x;
  z = DOOR.outside.z;
  yaw = Math.PI / 2;
  speed = 0;
  sit = 0;
  seatY = 0.47;
  walk = 0;
  walkPhase = 0;
  activity: Activity = 'idle';
  activityTime = 0;
  fade = 0;
  fadeTarget = 1;
  grey = 0;
  appear = 0;
  phase: Phase = 'entering';
  leaving = false;
  leaveTime = 0;
  celebrateLeft = 0;
  celebrateCount = 0;
  spot: Spot | null = null;
  pending: Spot | null = null;
  path: Vec2[] = [];
  pathIdx = 0;
  phaseTime = 0;
  dwellLeft = 0;
  homeRes: string | null = null;
  lastPoi: string | null = null;
  stuckTime = 0;
  nudged = false;
  spawnDelay = 0;
  riseFrom: Vec2 = { x: 0, z: 0 };
  riseTo: Vec2 = { x: 0, z: 0 };
  settleFrom: Vec2 = { x: 0, z: 0 };

  constructor(data: T) {
    this.key = data.key;
    this.data = data;
    this.state = data.state;
    this.deskIndex = data.deskIndex;
    const h = hashString(data.key);
    this.rng = mulberry32(h);
    this.seed = (h % 10007) / 10007;
  }

  get seatedDesk(): number {
    if (this.phase !== 'idle' || !this.spot) return -1;
    if (this.spot.id.startsWith('desk:') && this.spot.id.endsWith(':seat')) return this.deskIndex;
    return -1;
  }

  get settled(): boolean {
    return this.phase === 'idle';
  }
}

export interface CrowdUpdateOptions {
  animate: boolean;
  speed: number;
}

export class Crowd<T extends CrowdAgent = CrowdAgent> {
  private sims = new Map<string, AgentSim<T>>();
  private arr: AgentSim<T>[] = [];
  private reservations = new Map<string, string>();
  time = 0;
  private animate = true;
  private nextSpawnAt = 0;
  version = 0;
  onListChange: (() => void) | null = null;

  constructor(private readonly grid: NavGrid) {}

  get size(): number { return this.sims.size; }
  get(key: string): AgentSim<T> | undefined { return this.sims.get(key); }
  list(): readonly AgentSim<T>[] { return this.arr; }
  forEach(fn: (s: AgentSim<T>) => void): void { this.sims.forEach(fn); }

  deskOwner(index: number): AgentSim<T> | undefined {
    for (const s of this.arr) if (!s.leaving && s.deskIndex === index) return s;
    return undefined;
  }

  isReserved(res: string): boolean { return this.reservations.has(res); }
  reservedBy(res: string): string | undefined { return this.reservations.get(res); }

  sync(agents: T[]): void {
    let changed = false;
    const seen = new Set<string>();
    for (const a of agents) {
      seen.add(a.key);
      let s = this.sims.get(a.key);
      if (!s) {
        s = new AgentSim(a);
        this.sims.set(a.key, s);
        changed = true;
        this.spawn(s);
        continue;
      }
      s.data = a;
      if (s.leaving) {
        s.leaving = false;
        s.state = a.state;
        s.deskIndex = a.deskIndex;
        if (s.phase === 'exiting') s.phase = 'walking';
        this.onAgentChanged(s);
        continue;
      }
      if (s.state !== a.state || s.deskIndex !== a.deskIndex) {
        const prev = s.state;
        s.state = a.state;
        s.deskIndex = a.deskIndex;
        if (a.state === 'done' && prev !== 'done') s.celebrateLeft = CELEBRATE_SECONDS;
        this.onAgentChanged(s);
      }
    }
    for (const s of this.sims.values()) {
      if (!seen.has(s.key) && !s.leaving) this.beginLeave(s);
    }
    if (changed) this.bump();
  }

  drop(key: string): void {
    const s = this.sims.get(key);
    if (!s) return;
    this.releaseAll(s);
    this.sims.delete(key);
    this.bump();
  }

  clear(): void {
    this.sims.clear();
    this.reservations.clear();
    this.bump();
  }

  update(dtReal: number, opts: CrowdUpdateOptions): void {
    const dt = Math.min(dtReal, 0.1) * clamp(opts.speed, 0.25, 3);
    this.time += dt;
    this.animate = opts.animate;
    let gone = false;
    for (const s of this.arr) {
      if (opts.animate) this.step(s, dt);
      else this.snapStep(s, dt);
      if (s.phase === 'gone') gone = true;
    }
    if (opts.animate) this.separate(dt);
    if (gone) {
      for (const s of [...this.sims.values()]) {
        if (s.phase === 'gone') {
          this.releaseAll(s);
          this.sims.delete(s.key);
        }
      }
      this.bump();
    }
  }

  private bump(): void {
    this.arr = [...this.sims.values()];
    this.version++;
    this.onListChange?.();
  }

  private spawn(s: AgentSim<T>): void {
    const snap = !this.animate || this.time < INITIAL_SNAP_WINDOW;
    if (snap) {
      const spot = this.desiredSpot(s);
      this.placeAt(s, spot);
      s.appear = 0;
      s.fade = 0;
      return;
    }
    s.phase = 'entering';
    const at = Math.max(this.time, this.nextSpawnAt);
    s.spawnDelay = at - this.time;
    this.nextSpawnAt = at + 0.8;
    s.x = DOOR.outside.x;
    s.z = DOOR.outside.z;
    s.yaw = Math.PI / 2;
    s.pending = this.desiredSpot(s);
    this.reserve(s.pending.res, s.key);
  }

  private beginLeave(s: AgentSim<T>): void {
    s.leaving = true;
    s.leaveTime = 0;
    this.releaseHome(s);
    const door: Spot = { id: 'door', x: DOOR.spawn.x, z: DOOR.spawn.z, yaw: -Math.PI / 2, seat: null, activity: 'idle', res: null };
    if (!this.animate) { s.phase = 'gone'; return; }
    this.setGoal(s, door);
  }

  private onAgentChanged(s: AgentSim<T>): void {
    if (s.leaving) return;
    if (s.deskIndex >= 0 || s.state === 'disconnected') this.releaseHome(s);
    this.setGoal(s, this.desiredSpot(s));
  }

  private home(s: AgentSim<T>): { seat: Spot; side: Spot; desk: boolean } {
    if (s.deskIndex >= 0 && s.deskIndex < DESKS.length) {
      const d = DESKS[s.deskIndex];
      const f = yawDir(d.yaw);
      return {
        desk: true,
        seat: {
          id: `desk:${d.index}:seat`,
          x: d.seat.x, z: d.seat.z, yaw: d.yaw,
          seat: { x: d.seat.x + f.x * 0.05, z: d.seat.z + f.z * 0.05, y: 0.47 },
          activity: 'type', res: null,
        },
        side: { id: `desk:${d.index}:side`, x: d.side.x, z: d.side.z, yaw: d.sideYaw, seat: null, activity: 'idle', res: null },
      };
    }
    let poi = s.homeRes ? POIS.find((p) => `poi:${p.id}` === s.homeRes) : undefined;
    if (!poi) {
      poi =
        POIS.find((p) => p.overflow && !this.isReserved(`poi:${p.id}`)) ??
        POIS.find((p) => p.seat && p.wander && !this.isReserved(`poi:${p.id}`)) ??
        POIS.find((p) => !this.isReserved(`poi:${p.id}`)) ??
        POIS[0];
      s.homeRes = `poi:${poi.id}`;
      this.reservations.set(s.homeRes, s.key);
    }
    const seat = this.poiSpot(poi, 'laptop');
    seat.res = null;
    const back = yawDir(poi.yaw);
    let side: Spot = { ...seat, id: `${seat.id}:side`, seat: null };
    if (poi.seat) {
      const bx = poi.approach.x - back.x * 0.6;
      const bz = poi.approach.z - back.z * 0.6;
      if (this.grid.isWalkable(bx, bz)) side = { ...side, x: bx, z: bz };
    }
    return { desk: false, seat, side };
  }

  private poiSpot(p: Poi, activity?: Activity): Spot {
    return {
      id: `poi:${p.id}`,
      x: p.approach.x, z: p.approach.z, yaw: p.yaw,
      seat: p.seat ? { ...p.seat } : null,
      activity: activity ?? poiActivity(p.activity),
      res: `poi:${p.id}`,
      dwell: p.dwell,
    };
  }

  private isManager(s: AgentSim<T>): boolean {
    const name = 'name' in s.data && typeof (s.data as { name?: unknown }).name === 'string' ? (s.data as { name: string }).name : '';
    return /alfredo/i.test(s.key) || /alfredo/i.test(name);
  }

  private managerSpot(s: AgentSim<T>): Spot {
    const poi = POI_BY_ID['meeting-1'] ?? POIS.find((p) => p.id.startsWith('meeting-')) ?? POIS[0]!;
    let activity: Activity = 'relax';
    if (s.state === 'working') activity = 'type';
    else if (s.state === 'waiting') activity = 'tap';
    else if (s.state === 'done') activity = 'celebrate';
    else if (s.state === 'error') activity = 'slump';
    else if (s.state === 'unknown') activity = 'puzzled';
    return this.poiSpot(poi, activity);
  }

  private reportToManagerSpot(s: AgentSim<T>): Spot {
    const table = PLACES.meetingTable;
    const x = table.x + 1.1;
    const z = table.z + 0.15;
    const yaw = Math.atan2(table.x - x, table.z - z);
    return {
      id: `report:${s.key}`,
      x, z, yaw,
      seat: null,
      activity: s.celebrateLeft > 0.4 ? 'celebrate' : 'idle',
      res: null,
      dwell: [4, 8],
    };
  }

  private desiredSpot(s: AgentSim<T>): Spot {
    if (s.state === 'disconnected') return this.exitSpot(s);
    if (this.isManager(s)) return this.managerSpot(s);
    if (s.state === 'available') return this.wanderSpot(s);
    if (s.state === 'done') return this.reportToManagerSpot(s);
    const h = this.home(s);
    switch (s.state) {
      case 'working': return { ...h.seat, activity: h.desk ? 'type' : 'laptop' };
      case 'error': return { ...h.seat, activity: 'slump' };
      case 'waiting': return { ...h.side, activity: 'tap' };
      case 'unknown': return { ...h.side, activity: 'puzzled' };
      default: return h.side;
    }
  }

  private exitSpot(s: AgentSim<T>): Spot {
    const yaw = -Math.PI / 2;
    if (s.spot?.res?.startsWith('exit:') && this.reservedBy(s.spot.res) === s.key) return s.spot;
    for (let i = 0; i < EXIT_SPOTS.length; i++) {
      const res = `exit:${i}`;
      if (!this.isReserved(res)) {
        const e = EXIT_SPOTS[i];
        return { id: res, x: e.x, z: e.z, yaw, seat: null, activity: 'idle', res };
      }
    }
    const ang = s.rng() * Math.PI * 2;
    const p = this.grid.nearestFree(-10.5 + Math.cos(ang) * 1.2, -1.6 + Math.sin(ang) * 1.6) ?? DOOR.spawn;
    return { id: `exit:extra:${s.key}`, x: p.x, z: p.z, yaw, seat: null, activity: 'idle', res: null };
  }

  private wanderSpot(s: AgentSim<T>): Spot {
    const candidates = POIS.filter((p) => p.wander && p.id !== s.lastPoi && !p.id.startsWith('meeting-') && !this.isReserved(`poi:${p.id}`));
    const partnerWaiting = (id: string) => {
      const other = id === PING_PONG_POIS[0] ? PING_PONG_POIS[1] : PING_PONG_POIS[0];
      return this.isReserved(`poi:${other}`);
    };
    const poi = pickWeighted(s.rng, candidates, (p) => {
      if (p.activity === 'idle') return 0.6;
      if (p.activity === 'play') return partnerWaiting(p.id) ? 6 : 0.8;
      if (p.activity === 'relax') return 2.2;
      return 1.6;
    });
    if (!poi) {
      const h = this.home(s);
      return { ...h.side, activity: 'idle' };
    }
    return this.poiSpot(poi);
  }

  private reserve(res: string | null, key: string): void { if (res) this.reservations.set(res, key); }
  private release(res: string | null | undefined, key: string): void {
    if (res && this.reservations.get(res) === key) this.reservations.delete(res);
  }
  private releaseHome(s: AgentSim<T>): void {
    if (s.homeRes) { this.release(s.homeRes, s.key); s.homeRes = null; }
  }
  private releaseAll(s: AgentSim<T>): void {
    for (const [res, key] of [...this.reservations]) if (key === s.key) this.reservations.delete(res);
    s.homeRes = null;
  }

  private setGoal(s: AgentSim<T>, spot: Spot): void {
    const cur = s.pending ?? s.spot;
    if (cur && cur.id === spot.id) {
      if (s.pending) s.pending = spot; else s.spot = spot;
      if (s.phase === 'idle' || s.phase === 'settling') this.setActivity(s, spot.activity);
      if (spot.dwell && spot.res) s.dwellLeft = randRange(s.rng, spot.dwell[0], spot.dwell[1]);
      return;
    }
    if (s.pending && s.pending.res !== spot.res) this.release(s.pending.res, s.key);
    if (s.spot && s.spot.res !== spot.res) this.release(s.spot.res, s.key);
    this.reserve(spot.res, s.key);
    if (s.spot?.res?.startsWith('poi:')) s.lastPoi = s.spot.res.slice(4);
    if (!this.animate) { this.placeAt(s, spot); return; }
    if (s.phase === 'entering' || s.phase === 'rising') { s.pending = spot; return; }
    if ((s.phase === 'idle' || s.phase === 'settling') && s.sit > 0.02 && s.spot) {
      s.phase = 'rising'; s.phaseTime = 0; s.pending = spot;
      s.riseFrom = { x: s.x, z: s.z }; s.riseTo = { x: s.spot.x, z: s.spot.z };
      return;
    }
    s.pending = null; s.spot = spot; this.plan(s);
  }

  private setActivity(s: AgentSim<T>, a: Activity): void {
    if (s.activity === a) return;
    s.activity = a; s.activityTime = 0;
    if (a === 'celebrate') s.celebrateCount++;
  }

  private plan(s: AgentSim<T>): void {
    const spot = s.spot!;
    const res = findPath(this.grid, { x: s.x, z: s.z }, { x: spot.x, z: spot.z });
    s.stuckTime = 0;
    if (!res) { this.placeAt(s, spot); return; }
    s.path = res.points; s.pathIdx = 0; s.phase = 'walking'; s.phaseTime = 0;
  }

  private placeAt(s: AgentSim<T>, spot: Spot): void {
    s.pending = null; s.spot = spot; this.reserve(spot.res, s.key);
    if (spot.seat) { s.x = spot.seat.x; s.z = spot.seat.z; s.sit = 1; s.seatY = spot.seat.y; }
    else { s.x = spot.x; s.z = spot.z; s.sit = 0; }
    s.yaw = spot.yaw; s.speed = 0; s.walk = 0; s.path = []; s.phase = 'idle'; s.phaseTime = 0;
    this.setActivity(s, spot.activity);
    if (spot.dwell) s.dwellLeft = randRange(s.rng, spot.dwell[0], spot.dwell[1]);
    s.fadeTarget = s.state === 'disconnected' ? GHOST_OPACITY : 1;
  }

  private snapStep(s: AgentSim<T>, dt: number): void {
    s.activityTime += dt;
    s.fadeTarget = s.leaving ? 0 : s.state === 'disconnected' ? GHOST_OPACITY : 1;
    s.fade = s.fadeTarget; s.grey = s.state === 'disconnected' || s.leaving ? 1 : 0; s.appear = 1; s.walk = 0;
    if (s.leaving) { s.phase = 'gone'; return; }
    const target = s.pending ?? s.spot;
    if (s.phase !== 'idle' && target) this.placeAt(s, target);
    if (s.state === 'done' && s.activity === 'celebrate') {
      s.celebrateLeft -= dt;
      if (s.celebrateLeft <= 0) this.setGoal(s, this.desiredSpot(s));
    }
  }

  private step(s: AgentSim<T>, dt: number): void {
    s.phaseTime += dt; s.activityTime += dt;
    const ghost = s.state === 'disconnected' || s.leaving;
    s.fadeTarget = s.phase === 'exiting' ? 0 : ghost && s.phase === 'idle' ? GHOST_OPACITY : 1;
    s.fade = approach(s.fade, s.fadeTarget, dt * 1.6);
    s.grey = approach(s.grey, ghost ? 1 : 0, dt * 1.2);
    s.appear = approach(s.appear, 1, dt * 1.8);
    if (s.leaving && s.phase !== 'exiting' && s.phase !== 'gone') {
      s.leaveTime += dt;
      const nearDoor = Math.hypot(DOOR.spawn.x - s.x, DOOR.spawn.z - s.z) < 0.8;
      if (nearDoor || s.leaveTime > LEAVE_TIMEOUT) { s.sit = 0; s.phase = 'exiting'; s.phaseTime = 0; }
    }
    if (s.phase === 'entering') {
      if (s.spawnDelay > 0) { s.spawnDelay -= dt; return; }
      s.phase = 'walking'; s.phaseTime = 0;
      if (s.pending) { s.spot = s.pending; s.pending = null; this.plan(s); }
    } else if (s.phase === 'rising') {
      const t = Math.min(1, s.phaseTime / SIT_TIME);
      s.sit = 1 - t;
      s.x = s.riseFrom.x + (s.riseTo.x - s.riseFrom.x) * t;
      s.z = s.riseFrom.z + (s.riseTo.z - s.riseFrom.z) * t;
      if (t >= 1) {
        s.sit = 0;
        if (s.pending) { s.spot = s.pending; s.pending = null; this.plan(s); }
        else { s.phase = 'idle'; }
      }
    } else if (s.phase === 'walking') {
      this.walkAlong(s, dt);
    } else if (s.phase === 'settling') {
      const t = Math.min(1, s.phaseTime / SIT_TIME);
      s.sit = t;
      if (s.spot?.seat) {
        s.x = s.settleFrom.x + (s.spot.seat.x - s.settleFrom.x) * t;
        s.z = s.settleFrom.z + (s.spot.seat.z - s.settleFrom.z) * t;
        s.seatY = s.spot.seat.y;
      }
      if (t >= 1) { s.phase = 'idle'; s.sit = s.spot?.seat ? 1 : 0; this.setActivity(s, s.spot?.activity ?? 'idle'); }
    } else if (s.phase === 'idle') {
      if (s.state === 'done' && s.celebrateLeft > 0) {
        s.celebrateLeft -= dt;
        if (s.celebrateLeft <= 0) this.setGoal(s, this.desiredSpot(s));
      } else if (s.state === 'available' && s.dwellLeft > 0) {
        s.dwellLeft -= dt;
        if (s.dwellLeft <= 0) this.setGoal(s, this.desiredSpot(s));
      }
    } else if (s.phase === 'exiting') {
      s.fadeTarget = 0;
      if (s.fade < 0.05) s.phase = 'gone';
    }
  }

  private walkAlong(s: AgentSim<T>, dt: number): void {
    if (!s.spot) return;
    if (s.pathIdx >= s.path.length) {
      if (s.spot.seat) {
        s.phase = 'settling'; s.phaseTime = 0;
        s.settleFrom = { x: s.x, z: s.z };
      } else {
        s.phase = 'idle'; s.speed = 0; s.walk = 0;
        this.setActivity(s, s.spot.activity);
        if (s.spot.dwell) s.dwellLeft = randRange(s.rng, s.spot.dwell[0], s.spot.dwell[1]);
      }
      return;
    }
    const target = s.path[s.pathIdx];
    const dx = target.x - s.x; const dz = target.z - s.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.08) { s.pathIdx++; return; }
    const desiredYaw = Math.atan2(dx, dz);
    const turn = angleDelta(s.yaw, desiredYaw);
    s.yaw += clamp(turn, -TURN_RATE * dt, TURN_RATE * dt);
    s.speed = approach(s.speed, WALK_SPEED, ACCEL * dt);
    const step = Math.min(dist, s.speed * dt);
    s.x += Math.sin(s.yaw) * step;
    s.z += Math.cos(s.yaw) * step;
    s.walk = approach(s.walk, 1, dt * 4);
    s.walkPhase += dt * s.speed * 3.2;
    s.sit = approach(s.sit, 0, dt * 4);
  }

  private separate(dt: number): void {
    const arr = this.arr;
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i]; const b = arr[j];
        if (a.phase === 'gone' || b.phase === 'gone') continue;
        if (a.sit > 0.5 || b.sit > 0.5) continue;
        const dx = b.x - a.x; const dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        if (d < 1e-4 || d > SEPARATION) continue;
        const push = ((SEPARATION - d) / SEPARATION) * 0.5 * dt;
        const nx = dx / d; const nz = dz / d;
        a.x -= nx * push; a.z -= nz * push;
        b.x += nx * push; b.z += nz * push;
        a.nudged = true; b.nudged = true;
      }
    }
  }
}

function poiActivity(a: PoiActivity): Activity {
  switch (a) {
    case 'relax': return 'relax';
    case 'mug': return 'mug';
    case 'drink': return 'drink';
    case 'look': return 'look';
    case 'read': return 'read';
    case 'play': return 'play';
    case 'laptop': return 'laptop';
    case 'arcade': return 'type';
    default: return 'idle';
  }
}
