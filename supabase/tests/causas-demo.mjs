import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { makeFixture, demoOrigin } from './causas-local.mjs';

const app = await makeFixture();
const root = new URL('../../', import.meta.url);
const mime = {
  html:'text/html; charset=utf-8', js:'text/javascript; charset=utf-8',
  css:'text/css; charset=utf-8', svg:'image/svg+xml', jpg:'image/jpeg', woff2:'font/woff2',
  gz:'application/octet-stream', wasm:'application/wasm'
};
const config = "window.AGENDA_API='';window.AGENDA_PUBLIC_KEY='';window.CAUSAS_DEMO=true;";
const asset = /^(?:causas\/(?:(?:index|escanear)\.html|[a-z0-9._-]+\.(?:css|js)|(?:ocr|lectores)\/[a-z0-9._-]+\.(?:js|gz|wasm))|agenda\/(?:index\.html|agenda\.css|[a-z0-9._-]+\.js)|fonts\/[a-z0-9._-]+\.woff2|logo-oficial\.svg|palacio\.jpg)$/i;

createServer(async (req,res) => {
  try {
    const url = new URL(req.url, demoOrigin);
    if (url.origin !== demoOrigin || req.headers.host !== url.host) return res.writeHead(403).end();
    if (url.pathname.startsWith('/api/')) {
      const request = new Request(url, { method:req.method, headers:req.headers,
        body:req.method === 'POST' ? req : undefined, duplex:'half' });
      const handle = /^\/api\/(?:admin\/|slots$|requests$)/.test(url.pathname) ? app.agenda : app.handle;
      const response = await handle(request);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      return res.end(Buffer.from(await response.arrayBuffer()));
    }
    if (req.method !== 'GET') return res.writeHead(405).end();
    if (url.pathname === '/' || url.pathname === '/causas') {
      return res.writeHead(302,{Location:'/causas/'}).end();
    }
    if (url.pathname === '/agenda') return res.writeHead(302,{Location:'/agenda/'}).end();
    const file = url.pathname.slice(1).replace(/^(agenda|causas)\/$/,'$1/index.html');
    if (file !== 'agenda-config.js' && !asset.test(file)) return res.writeHead(404).end();
    const body = file === 'agenda-config.js' ? config : await readFile(new URL(file, root));
    res.writeHead(200, {
      'Content-Type':mime[file.split('.').pop()], 'Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob: data:; connect-src 'self'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'"
    });
    res.end(body);
  } catch {
    res.writeHead(500).end();
  }
}).listen(8531, '127.0.0.1', () => console.log(demoOrigin + '/causas/ · '+demoOrigin+'/agenda/ · Solo datos ficticios'));
