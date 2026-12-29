import { createHandler } from './api.mjs';


const env = Deno.env.toObject();
const url = env.SUPABASE_URL;
const secret = JSON.parse(env.SUPABASE_SECRET_KEYS || '{}').default || env.SUPABASE_SERVICE_ROLE_KEY;
const publishable = JSON.parse(env.SUPABASE_PUBLISHABLE_KEYS || '{}').default || env.SUPABASE_ANON_KEY;
const origins = (env.CAUSAS_ORIGINS || 'https://tribunaleclesiasticomaracaibo.org,https://www.tribunaleclesiasticomaracaibo.org')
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
  async create(email: string, password: string) {
    // Solo se llama tras consumir el código emitido por coordinación.
    const headers = new Headers({ apikey: secret, 'Content-Type': 'application/json' });
    if (!secret.startsWith('sb_secret_')) headers.set('Authorization', 'Bearer ' + secret);
    const response = await fetch(url + '/auth/v1/admin/users', {
      method: 'POST', headers, body: JSON.stringify({email,password,email_confirm:true}),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return null;
    const user = await response.json();
    return { id: user.id };
  },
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

// Ninguna ruta o clave de Storage se entrega al navegador.
async function objectRequest(method: 'GET'|'POST'|'DELETE', path: string, bytes?: Uint8Array, mime?: string) {
  if (!/^[0-9a-f-]{36}\.(pdf|jpg|png|webp|docx|xlsx)$/.test(path)) throw new Error('Ruta inválida');
  const headers = new Headers({apikey:secret});
  if (!secret.startsWith('sb_secret_')) headers.set('Authorization','Bearer '+secret);
  const endpoint = url+'/storage/v1/object/' + (method==='GET'?'authenticated/':'') +
    'expedientes' + (method==='DELETE'?'':'/'+path);
  if (method==='POST') {
    headers.set('Content-Type',mime!);
    headers.set('Cache-Control','max-age=0');
    headers.set('x-upsert','false');
  }
  if (method==='DELETE') headers.set('Content-Type','application/json');
  const response = await fetch(endpoint,{
    method,headers,redirect:'error',signal:AbortSignal.timeout(45000),
    body:method==='DELETE' ? JSON.stringify({prefixes:[path]}) : bytes
  });
  if (!response.ok) throw new Error('Storage no disponible');
  return response;
}

const storage = {
  async put(path: string, bytes: Uint8Array, mime: string) {
    await (await objectRequest('POST',path,bytes,mime)).text();
  },
  async get(path: string) {
    return new Uint8Array(await (await objectRequest('GET',path)).arrayBuffer());
  },
  async remove(path: string) {
    await (await objectRequest('DELETE',path)).text();
  }
};

Deno.serve(createHandler({ rpc, auth, origins, storage }));
