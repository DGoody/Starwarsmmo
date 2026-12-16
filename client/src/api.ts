import type {
  CharacterView,
  CommandPayload,
  CommandType,
  GalaxyData,
  ServerEvent,
  FitResult,
  HullStats,
  ModuleStats,
} from '@swmmo/shared';

export interface InventoryView {
  ships: {
    id: number;
    classId: string;
    name: string;
    fuel: number;
    fuelCapacity: number;
    status: string;
    locType: string;
    locId: number;
    active: boolean;
  }[];
  items: {
    id: number;
    typeId: string;
    name: string;
    kind: 'stack' | 'unique';
    quantity: number;
    locType: string;
    locId: number;
    condition: number | null;
    soulbound: boolean;
    hazard: string | null;
    mass: number;
    stats: Record<string, unknown> | null;
    accessible: boolean;
  }[];
}
export interface Catalog {
  items: {
    id: string;
    name: string;
    price: number;
    vendors: string[];
    hazard: string | null;
    contraband: boolean;
    mass: number;
    module: ModuleStats | null;
  }[];
  ships: { id: string; name: string; price: number; soldAt: string[]; stats: HullStats }[];
  refuelPricePerUnit: number;
  vendorSellRatio: number;
}

let token: string | null = localStorage.getItem('token');
export const getToken = () => token;
// Notifications are replayed from the last sequence number seen, per character.
const seqKey = () => `lastSeq:${characterId ?? 0}`;
export const getLastSeq = () => Number(localStorage.getItem(seqKey())) || 0;
export const setLastSeq = (n: number) => localStorage.setItem(seqKey(), String(n));
let characterId: number | null = Number(localStorage.getItem('character')) || null;
export const getCharacterId = () => characterId;
export function setCharacterId(id: number | null) {
  characterId = id;
  if (id) localStorage.setItem('character', String(id));
  else localStorage.removeItem('character');
}
export function setToken(t: string | null) {
  token = t;
  if (t) localStorage.setItem('token', t);
  else localStorage.removeItem('token');
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(new Error(body.message ?? res.statusText), {
      status: res.status,
      code: body.error,
    });
  return body as T;
}

export const api = {
  async auth(mode: 'login' | 'register', username: string, password: string) {
    const r = await req<{ token: string }>(`/api/${mode}`, {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setToken(r.token);
  },
  galaxy: () => req<GalaxyData>('/api/galaxy'),
  me: () =>
    req<{
      character: CharacterView | null;
      characters: CharacterView[];
      serverTime: string;
      timeScale: number;
    }>('/api/me'),
  wrecks: () =>
    req<
      {
        id: number;
        kind: string;
        label: string;
        items: number;
        yours: boolean;
        priorityUntil: string | null;
      }[]
    >('/api/wrecks'),
  inventory: () => req<InventoryView>('/api/inventory'),
  shipFit: (id: number) =>
    req<{
      shipId: number;
      hull: HullStats;
      modules: {
        slotId: string;
        assetId: number;
        typeId: string;
        name: string;
        condition: number | null;
        stats: ModuleStats;
      }[];
      result: FitResult;
    }>(`/api/ships/${id}/fit`),
  catalog: () => req<Catalog>('/api/catalog'),
  command: <T extends CommandType, R = CharacterView>(type: T, payload: CommandPayload<T>) =>
    req<R>('/api/command', { method: 'POST', body: JSON.stringify({ type, payload }) }),
};

/** Opens the push channel; reconnects automatically until closed. */
export function connectEvents(onEvent: (e: ServerEvent) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(
      `${proto}://${location.host}/ws?token=${encodeURIComponent(token ?? '')}&character=${characterId ?? ''}&since=${getLastSeq()}`,
    );
    ws.onmessage = (m) => onEvent(JSON.parse(m.data));
    ws.onclose = (ev) => {
      if (!closed && ev.code !== 4401) setTimeout(open, 2000);
    };
  };
  open();
  return () => {
    closed = true;
    ws?.close();
  };
}
