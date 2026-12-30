import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { makeFixture } from './local.mjs';

const port = Number(process.env.DEMO_PORT || 8523);
const origin = 'http://127.0.0.1:' + port;
const app = await makeFixture(origin, process.env.DEMO_PASSWORD);
setInterval(() => app.tick().catch(() => console.warn('Revise el simulador de avisos.')), 60000).unref();
// La migración ya publica cuatro semanas. Simular la renovación en la demo.
setInterval(() => app.db.exec('select agenda.publish_interviews()')
  .catch(() => console.warn('Revise la renovación de turnos.')), 3600000).unref();

const root = new URL('../../', import.meta.url);
const mime = {html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',
  jpg:'image/jpeg',webp:'image/webp',png:'image/png',svg:'image/svg+xml',woff2:'font/woff2',pdf:'application/pdf',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
createServer(async (req,res) => {
  try {
    if (req.headers.host !== '127.0.0.1:' + port) { res.writeHead(403).end(); return; }
    const url = new URL(req.url, origin);
    if (url.pathname.startsWith('/api/')) {
      const request = new Request(url, { method:req.method, headers:req.headers,
        body: req.method === 'POST' ? req : undefined, duplex:'half' });
      const response = await app.handle(request);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const file = /^\/(?:admin|agenda)\/$/.test(url.pathname) ? url.pathname.slice(1) + 'index.html' : url.pathname.slice(1) || 'index.html';
    const type = mime[file.split('.').pop()];
    if (!type || !/^(?:(?:agenda\/|admin\/|fonts\/)?[a-zA-Z0-9._-]+|causas\/fumus\.(?:js|css))$/.test(file)) throw Error('Not found');
    let body = await readFile(new URL(file, root));
    if (file === 'agenda-config.js') body = "window.AGENDA_API = ''; window.AGENDA_PUBLIC_KEY = ''; window.AGENDA_STANDALONE = true;";
    if (file === 'agenda/index.html' && !process.env.DEMO_PASSWORD) {
      body = body.toString().replace('<form id="login"', '<p class="demo">Acceso de demostración. Use solo datos ficticios.</p><form id="login"')
        .replace('</body>', '<script>document.addEventListener("DOMContentLoaded",()=>{const f=document.querySelector("#login");f.elements.email.defaultValue="admin@example.invalid";f.elements.password.defaultValue="'+app.password+'";});</script></body>');
    }
    res.writeHead(200,{'Content-Type':type, 'Cache-Control':'no-store',
      'Content-Security-Policy':"connect-src 'self'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'"});
    res.end(body);
  } catch (e) {
    res.writeHead(404).end();
  }
}).listen(port,'127.0.0.1',()=>console.log(origin + '/citas.html', origin + '/agenda/'));
