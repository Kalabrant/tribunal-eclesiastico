import { createHandler } from './api.mjs';
import { whatsappSender } from './whatsapp.mjs';

declare const EdgeRuntime: { waitUntil(task: Promise<unknown>): void };

const env = Deno.env.toObject();
const url = env.SUPABASE_URL;
const secret = JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default || env.SUPABASE_SERVICE_ROLE_KEY;
const publishable = JSON.parse(env.SUPABASE_PUBLISHABLE_KEYS || '{}').default || env.SUPABASE_ANON_KEY;
const origins = (env.AGENDA_ORIGINS || 'https://tribunaleclesiasticomaracaibo.org,https://www.tribunaleclesiasticomaracaibo.org')
  .split(',').map(value => value.trim());

async function rpc(name: string, params: Record<string, unknown>) {
  const headers = new Headers({ apikey: secret, 'Content-Type': 'application/json' });
  if (!secret.startsWith('sb_secret_')) headers.set('Authorization', 'Bearer ' + secret);
  const response = await fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST', headers, body: JSON.stringify(params), signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('RPC no disponible');
  return response.json();
}

function authRequest(path: string, token?: string, body?: object) {
  const headers = new Headers({ apikey: publishable, 'Content-Type': 'application/json' });
  if (token) headers.set('Authorization', 'Bearer ' + token);
  return fetch(url + '/auth/v1/' + path, {
    method: path === 'user' ? 'GET' : 'POST',
    headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000)
  });
}

// Solo se lee session_id de tokens emitidos o ya validados por Supabase Auth.
function sessionDetails(token: string) {
  const claims = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const { session_id, exp } = JSON.parse(atob(claims));
  return { sessionId: session_id, expiresAt: exp * 1000 };
}

const auth = {
  async login(email: string, password: string) {
    const response = await authRequest('token?grant_type=password', undefined, { email, password });
    if (response.status === 429) return { limited: true };
    if (!response.ok) return null;
    const session = await response.json();
    return {
      token: session.access_token, id: session.user?.id,
      ...sessionDetails(session.access_token)
    };
  },
  async user(token: string) {
    const response = await authRequest('user', token);
    return response.ok ? { id: (await response.json()).id, ...sessionDetails(token) } : null;
  },
  async logout(token: string) {
    const response = await authRequest('logout?scope=local', token);
    if (!response.ok && response.status !== 401) throw new Error('No se pudo cerrar la sesión');
  }
};

Deno.serve(createHandler({
  rpc, auth, origins, notify: whatsappSender(env),
  waitUntil: (task: Promise<unknown>) => EdgeRuntime.waitUntil(task)
}));
