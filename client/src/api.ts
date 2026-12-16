import type {
  CharacterView,
  CommandPayload,
  CommandType,
  GalaxyData,
  ServerEvent,
} from '@swmmo/shared';

let token: string | null = localStorage.getItem('token');
export const getToken = () => token;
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
    req<{ character: CharacterView | null; serverTime: string; timeScale: number }>('/api/me'),
  command: <T extends CommandType>(type: T, payload: CommandPayload<T>) =>
    req<CharacterView>('/api/command', { method: 'POST', body: JSON.stringify({ type, payload }) }),
};

/** Opens the push channel; reconnects automatically until closed. */
export function connectEvents(onEvent: (e: ServerEvent) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token ?? '')}`);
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
