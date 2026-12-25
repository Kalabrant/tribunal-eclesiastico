import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { makeFixture } from './local.mjs';

const port = Number(process.env.DEMO_PORT || 8523);
const origin = 'http://127.0.0.1:' + port;
const app = await makeFixture(origin, process.env.DEMO_PASSWORD);
setInterval(() => app.tick().catch(() => console.warn('Revise el simulador de avisos.')), 60000).unref();
if (!process.env.DEMO_PASSWORD) {
  const session = await app.services.auth.login('admin@example.invalid',app.password);
  const sampleDays = await app.db.query("select to_char(current_date+i,'YYYY-MM-DD') as day from generate_series(2,15) i where extract(isodow from current_date+i) <= 5 limit 6");
  for (const {day} of sampleDays.rows) {
    for (const [start,end] of [['08:00','08:45'],['09:00','10:00'],['10:30','11:00'],['11:15','12:00']]) {
      await app.services.rpc('tribunal_agenda',{op:'create',data:{date:day,start,end},actor:app.id,session_key:session.sessionId});
    }
  }
  await app.services.auth.logout(session.token);
}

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
    const file = url.pathname === '/admin/' ? 'admin/index.html' : url.pathname.slice(1) || 'index.html';
    const type = mime[file.split('.').pop()];
    if (!type || !/^(?:admin\/|fonts\/)?[a-zA-Z0-9._-]+$/.test(file)) throw Error('Not found');
    let body = await readFile(new URL(file, root));
    if (file === 'agenda-config.js') body = "window.AGENDA_API = ''; window.AGENDA_PUBLIC_KEY = '';";
    if (file === 'admin/index.html' && !process.env.DEMO_PASSWORD) {
      body = body.toString().replace('<form id="login"', '<p>Acceso de demostración. Use solo datos ficticios.</p><form id="login"')
        .replace('</body>', '<script>document.addEventListener("DOMContentLoaded",()=>{const f=document.querySelector("#login");f.elements.email.defaultValue="admin@example.invalid";f.elements.password.defaultValue="'+app.password+'";});</script></body>');
    }
    res.writeHead(200,{'Content-Type':type, 'Cache-Control':'no-store',
      'Content-Security-Policy':"connect-src 'self'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'"});
    res.end(body);
  } catch (e) {
    res.writeHead(404).end();
  }
}).listen(port,'127.0.0.1',()=>console.log(origin + '/citas.html', origin + '/admin/'));
