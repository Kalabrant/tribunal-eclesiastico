import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHandler } from '../functions/agenda/api.mjs';
import { whatsappSender } from '../functions/agenda/whatsapp.mjs';
import { makeFixture } from './local.mjs';

const origin = 'http://127.0.0.1:8523';
const day = '2099-01-06'; // martes
const email = 'admin@example.invalid';
let app, token;

async function call(path, body, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (options.origin !== null) headers.Origin = options.origin || origin;
  if (options.token) headers.Authorization = 'Bearer ' + options.token;
  const response = await (options.handle || app.handle)(new Request(origin + '/api/' + path, {
    headers, method: options.method || (body ? 'POST' : 'GET'), body: JSON.stringify(body)
  }));
  const data = await response.json();
  assert.equal(response.status, options.status || 200, path + ' · ' + (data.error || response.status));
  return data;
}
const admin = (path, body, status, method) => call('admin/' + path, body, { token, status, method });
const publish = (start = '08:00', end = '08:30', date = day, status = 201) =>
  admin('slots', { date, start, end }, status);
const person = (slot, consent = true) => ({
  requestId: randomUUID(), slotId: slot.id, name: 'Persona de prueba', phone: '+584140000000', consent
});
const book = (data, status = 201, handle) => call('requests', data, { status, handle });
const change = (request, action, status) => admin('requests/' + request.id, { action }, status);
const list = async () => (await admin('schedule')).slots;
const visible = async () => (await call('slots')).slots;
const advance = async () => app.db.exec("update agenda.notices set due_at=now()-interval '1 minute' where state='queued'");

before(async () => { app = await makeFixture(origin); });
after(async () => { await app.db.close(); });
beforeEach(async () => {
  await app.db.exec('truncate agenda.slots, agenda.requests, agenda.notices, agenda.tickets');
  app.notices.length = 0;
  ({ token } = await call('admin/login', { email, password: app.password }));
});

test('la sesión y la lista privada de administradores son obligatorias', async () => {
  await call('admin/login', { email, password: 'incorrecta' }, { status: 401 });
  await call('admin/schedule', undefined, { status: 401 });
  await call('admin/slots', { actor: app.id }, { token: randomUUID(), status: 401 });
  await call('slots', undefined, { status: 403, origin: 'https://otro.example' });
  const session = app.services.auth.user(token);
  await admin('logout', {});
  await admin('schedule', undefined, 401);
  const revoked = createHandler({ ...app.services, auth: { ...app.services.auth, user: () => session } });
  await call('admin/schedule', undefined, { token, status: 401, handle: revoked });
  const other = createHandler({ ...app.services, auth: { ...app.services.auth, user: () => ({...session, id:randomUUID()}) } });
  await call('admin/schedule', undefined, { token, status: 401, handle: other });
  const result = await app.db.query("select has_schema_privilege('anon', 'agenda','usage') as tables, has_function_privilege('authenticated','public.tribunal_agenda(text,jsonb,uuid,uuid)','execute') as rpc");
  assert.deepEqual(result.rows[0], { tables: false, rpc: false });
});

test('se rechazan lunes, viernes, fines de semana, fechas inválidas y turnos pasados', async () => {
  for (const date of ['2099-01-05','2099-01-09','2099-01-10','2099-01-11','2099-02-31','2000-01-04']) {
    await publish('08:00','08:30',date,400);
  }
  assert.deepEqual(await visible(),[]);
});

test('se rechazan horas fuera de la jornada, inicios desalineados y duraciones distintas de media hora', async () => {
  for (const [start, end] of [
    ['07:30','08:00'], ['12:00','12:30'], ['11:45','12:15'],
    ['08:15','08:45'], ['09:01','09:31'], ['11:29','11:59'],
    ['09:00','08:30'], ['09:00','09:00'], ['08:00','08:15'],
    ['08:00','08:45'], ['11:00','12:00'], ['11:59','12:00']
  ]) await publish(start, end, day, 400);
  assert.deepEqual(await visible(),[]);
});

test('martes, miércoles y jueves admiten ocho turnos contiguos de 08:00 a 12:00 en Maracaibo', async () => {
  const hours = ['08:00','08:30','09:00','09:30','10:00','10:30','11:00','11:30','12:00'];
  const expected = [];
  for (const date of [day,'2099-01-07','2099-01-08']) {
    for (let i=0; i<hours.length-1; i++) {
      const start = hours[i], end = hours[i+1];
      const {id} = await publish(start,end,date);
      expected.push({id,date,start,end});
    }
  }
  await publish('08:00','08:30',day,409);
  assert.deepEqual(await visible(),expected);
});

test('la renovación diaria cubre 28 días, conserva citas y respeta los turnos retirados', async () => {
  const publishWindow = async date => (await app.db.query(
    'select agenda.publish_interviews($1) as added',[date]
  )).rows[0].added;
  assert.equal(await publishWindow(day),96);
  const slots = await visible();
  assert.equal(slots.length,96);
  assert.equal(slots[0].date,day);
  assert.equal(slots[0].start,'08:00');
  assert.equal(slots.at(-1).date,'2099-01-29');
  assert.equal(slots.at(-1).end,'12:00');
  assert.equal(new Set(slots.map(s => s.date)).size,12);
  assert.equal(await publishWindow(day),0);
  await book(person(slots[8]));
  await admin('slots/' + slots[9].id,undefined,200,'DELETE');
  assert.equal(await publishWindow('2099-01-07'),8);
  const next = await visible();
  assert.equal(next.at(-1).date,'2099-02-03');
  assert.equal(next.length,102);
  assert.equal(next.some(s=>s.date===slots[8].date && ['08:00','08:30'].includes(s.start)),false);
  assert.equal((await list()).filter(s=>s.status==='pending').length,1);
  await publish('08:30','09:00',slots[9].date);
  assert.equal(await publishWindow('2099-01-07'),0);
  assert.equal((await visible()).length,103);
  const { rows } = await app.db.query("select has_function_privilege('authenticated','agenda.publish_interviews(date)','execute') as permitted");
  assert.equal(rows[0].permitted,false);
});

test('PostgreSQL valida el horario aunque los datos no pasen por el formulario', async () => {
  for (const [date,start,end] of [
    ['2099-01-05','08:00','08:30'],['2099-01-09','09:00','09:30'],
    [day,'08:00','09:00'],[day,'08:01','08:31'],[day,'11:45','12:15'],
    ['2026-12-29','08:00','08:30']
  ]) {
    await assert.rejects(app.db.query('insert into agenda.slots(starts_at,ends_at) values ($1,$2)',
      [date+' '+start+'-04',date+' '+end+'-04']),{ code:'23514' });
  }
});

test('el administrador puede retirar y volver a publicar manualmente el último turno', async () => {
  const slot = await publish('11:30','12:00');
  await admin('slots/' + slot.id, undefined, 200, 'DELETE');
  assert.deepEqual(await visible(),[]);
  await book(person(slot),409);
  const {id} = await publish('11:30','12:00');
  assert.deepEqual(await visible(),[{id,date:day,start:'11:30',end:'12:00'}]);
});

test('dos solicitudes para un turno dan una sola reserva y se puede repetir la misma petición', async () => {
  const slot = await publish();
  const one = person(slot);
  const two = { ...person(slot), phone: '+584120000000' };
  const submit = data => app.handle(new Request(origin + '/agenda/api/requests', {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data)
  }));
  const responses = await Promise.all([submit(one),submit(two)]);
  assert.deepEqual(responses.map(r => r.status).sort(),[201,409]);
  const index = responses.findIndex(r => r.ok);
  const saved = await responses[index].json();
  const winner = [one,two][index];
  assert.equal(saved.status,'pending');
  assert.equal((await book(winner)).code,saved.code);
  await book({ ...winner, name: 'Otro nombre' },409);
  assert.equal(saved.phone,undefined);
  assert.deepEqual(await visible(),[]);
  assert.equal((await list()).length,1);
  assert.deepEqual(app.notices.map(n => n.kind),['pending']);
  await admin('slots/' + slot.id,undefined,409,'DELETE');
});

const currentYear = new Intl.DateTimeFormat('es-VE',{timeZone:'America/Caracas',year:'numeric'}).format(new Date());

test('las respuestas son opcionales y las reservas sin entrevista siguen siendo válidas', async () => {
  const first = person(await publish(),false);
  const receipt = await book(first);
  assert.equal((await book({...first,interview:{}})).code,receipt.code);
  await book({...person(await publish('08:30','09:00'),false),interview:{ year:'1900' }});
  await book({...person(await publish('09:00','09:30'),false),interview:{ callback:'tarde',year:currentYear }});
  assert.deepEqual((await list()).map(s=>s.request.interview),[{}, {year:'1900'}, {callback:'tarde',year:currentYear}]);
  assert.deepEqual(app.notices,[]);
});

test('solo la agenda privada muestra las respuestas y las conserva tras la confirmación', async () => {
  const interview = {
    email:'persona@example.invalid',callback:'temprano',topic:'orientacion',
    marriage:'catolico',place:'maracaibo',year:'1998',civil:'separacion'
  };
  const data = {...person(await publish()),interview};
  const receipt = await book(data);
  assert.deepEqual(await book(data),receipt);
  await book({...data,interview:{...interview,topic:'seguimiento'}},409);
  await book({...data,interview:{}},409);
  const [{request}] = await list();
  assert.deepEqual(request.interview,interview);
  const confirmed = await change(request,'confirm');
  const retry = await book(data);
  assert.equal(retry.status,'confirmed');
  assert.equal(retry.code,receipt.code);
  assert.deepEqual((await list())[0].request.interview,interview);
  await advance();
  await app.tick();
  assert.deepEqual(app.notices.map(n=>n.kind),['pending','confirmed','reminder']);
  const unauthenticated = await call('admin/schedule',undefined,{status:401});
  const external = JSON.stringify([receipt,confirmed,retry,await call('slots'),unauthenticated,app.notices]);
  assert.ok(!external.includes('"interview"'));
  for (const [key,value] of Object.entries(interview)) {
    assert.ok(!external.includes(JSON.stringify(key)+':') && !external.includes(JSON.stringify(value)),key);
  }
});

test('la siguiente persona que reserva un turno liberado no hereda las respuestas anteriores', async () => {
  const slot = await publish();
  const interview = {topic:'documentos',marriage:'civil',place:'venezuela',civil:'tramite'};
  await book({...person(slot,false),interview});
  const [{request}] = await list();
  await change(request,'reject');
  assert.deepEqual(await visible(),[{id:slot.id,date:day,start:'08:00',end:'08:30'}]);
  await book({...person(slot,false),name:'Otra persona',phone:'+584120000000'});
  const history = await list();
  assert.deepEqual(history.find(s=>s.status==='rejected').request.interview,interview);
  assert.deepEqual(history.find(s=>s.status==='pending').request.interview,{});
});

test('se rechazan respuestas inválidas antes de ocupar el turno o enviar avisos', async () => {
  const slot = await publish();
  const data = person(slot);
  for (const interview of [
    null,[],42,'texto',{topic:'otra',detalle:'texto libre'},
    {email:'sin-dominio'},{email:'prueba@example'},{email:'a b@example.org'},
    {email:'a'.repeat(243)+'@example.org'},{email:null},
    {callback:'noche'},{topic:'desconocido'},{marriage:'no'},{place:'Maracaibo'},
    {year:2001},{year:'1899'},{year:'20xx'},{year:String(Number(currentYear)+1)},
    {civil:'casado'},{civil:['divorcio']},{place:{ciudad:'Maracaibo'}}
  ]) await book({...data,interview},400);
  assert.deepEqual((await visible()).map(s=>s.id),[slot.id]);
  assert.deepEqual(app.notices,[]);
  const interview = {topic:'otra',marriage:'otro',place:'exterior',civil:'divorcio'};
  await book({...data,interview});
  assert.deepEqual((await list())[0].request.interview,interview);
});

test('la confirmación programa exactamente un recordatorio 24 horas antes en Maracaibo', async () => {
  const data = person(await publish('09:30','10:00'));
  await book(data);
  const [{ request }] = await list();
  await change(request,'confirm');
  await change(request,'confirm',409);
  assert.equal((await book(data)).status,'confirmed');
  const [slot] = await list();
  assert.equal(slot.status,'confirmed');
  const reminder = slot.request.notifications.find(n => n.kind === 'reminder');
  assert.deepEqual(reminder, { kind:'reminder',state:'queued',dueAt:Date.parse(day + 'T09:30:00-04:00')-86400000 });
  assert.deepEqual(await app.tick(),[]);
  assert.deepEqual(app.notices.map(n => n.kind),['pending','confirmed']);
  await advance();
  const [task] = await app.tick();
  assert.match(task.url,/\/functions\/v1\/agenda\/api\/dispatch$/);
  await call('dispatch',task.body,{origin:null,status:401});
  await call('dispatch',{ticket:randomUUID()},{status:401});
  assert.deepEqual(await app.tick(),[]);
  assert.deepEqual(app.notices.map(n => n.kind),['pending','confirmed','reminder']);
  assert.ok(app.notices.every(n => n.phone === data.phone && !n.name));
});

test('rechazar y cancelar liberan el turno y anulan los recordatorios pendientes', async () => {
  const slot = await publish();
  await book(person(slot));
  const [{ request }] = await list();
  await change(request,'reject');
  await change(request,'confirm',409);
  assert.equal((await visible())[0].id,slot.id);
  await book(person(slot));
  const pending = (await list()).find(s => s.status === 'pending').request;
  await change(pending,'confirm');
  await change(pending,'cancel');
  await advance();
  assert.deepEqual(await app.tick(),[]);
  assert.deepEqual(app.notices.map(n => n.kind),['pending','rejected','pending','confirmed','cancelled']);
  assert.equal((await visible())[0].id,slot.id);
  const cancelled = (await list()).find(s => s.status === 'cancelled');
  assert.equal(cancelled.request.notifications.find(n => n.kind === 'reminder').state,'skipped');
});

test('sin autorización o sin integración no se encola ningún mensaje', async () => {
  const off = createHandler({ ...app.services, notify:null, demo:false });
  assert.equal((await call('slots',undefined,{handle:off})).whatsapp,false);
  await book(person(await publish(),false));
  const data = person(await publish('09:00','09:30'));
  await book(data,201,off);
  for (const {request} of await list()) {
    assert.equal(request.consent,false);
    await change(request,'confirm');
  }
  assert.ok((await list()).every(s => !s.request.notifications.length));
  assert.deepEqual(app.notices,[]);
});

test('se validan los datos y se limitan las solicitudes de un mismo teléfono', async () => {
  const first = person(await publish());
  for (const bad of [{ phone:'123' },{ name:'<p>' },{ consent:'false' },{ requestId:'1' }]) {
    await book({ ...first,...bad },400);
  }
  await book(first);
  await book(person(await publish('09:00','09:30')));
  await book(person(await publish('10:00','10:30')));
  await book(person(await publish('11:00','11:30')),429);
  assert.equal((await visible()).length,1);
});

test('sin destino para la tarea programada se ofrece contacto por teléfono', async () => {
  await app.db.exec('delete from agenda.settings');
  try {
    assert.equal((await call('slots')).whatsapp,false);
    await book(person(await publish()));
    assert.equal((await list())[0].request.consent,false);
    assert.deepEqual(app.notices,[]);
  } finally {
    await app.db.exec("insert into agenda.settings(project_ref) values ('localdemolocaldemo00')");
  }
});

test('un recordatorio vencido espera a que se resuelva la confirmación', async () => {
  await book(person(await publish()));
  const [{ request }] = await list();
  const offline = createHandler({ ...app.services, notify:async () => ({outcome:'retry'}) });
  await call('admin/requests/' + request.id,{action:'confirm'},{token,handle:offline});
  await advance();
  await app.tick();
  assert.deepEqual(app.notices.map(n => n.kind),['pending','confirmed']);
  await change(request,'cancel');
  await app.tick();
  assert.deepEqual(app.notices.map(n => n.kind),['pending','confirmed','cancelled']);
});

test('una avería de WhatsApp no deshace la reserva y limita los reintentos', async () => {
  const retry = createHandler({ ...app.services, notify:async () => ({outcome:'retry'}) });
  await book(person(await publish()),201,retry);
  assert.equal((await list())[0].request.notifications[0].state,'queued');
  assert.deepEqual(await app.tick(retry),[]);
  for (let i=0;i<3;i++) {
    await advance();
    await app.tick(retry);
  }
  assert.equal((await list())[0].request.notifications[0].state,'failed');
  assert.deepEqual(await visible(),[]);
  assert.deepEqual(await app.tick(),[]);
});

test('plantillas de WhatsApp solo con fecha y hora, sin datos de la causa', async () => {
  assert.equal(whatsappSender({}),null);
  const config = { WA_PHONE_NUMBER_ID:'123',WA_TOKEN:'simulado',WA_GRAPH_VERSION:'v99.0',
    WA_PENDING:'prueba_pendiente',WA_CONFIRMED:'prueba_confirmada',WA_REMINDER:'prueba_recordatorio' };
  const job = { phone:'+584140000000',kind:'pending',slot:{ date:day,start:'08:30' } };
  const notify = whatsappSender(config,async (url,options) => {
    assert.equal(url,'https://graph.facebook.com/v99.0/123/messages');
    const body = JSON.parse(options.body);
    assert.equal(body.to,job.phone.slice(1));
    assert.equal(body.template.name,config.WA_PENDING);
    assert.deepEqual(body.template.components[0].parameters.map(p => p.text),['06/01/2099','08:30 a. m.']);
    return Response.json({messages:[{ id:'simulado' }]});
  });
  assert.deepEqual(await notify(job),{ outcome:'sent',provider:'simulado' });
  assert.deepEqual(await notify({...job,kind:'cancelled'}),{ outcome:'skipped' });
  for (const [status,outcome] of [[400,'failed'],[429,'retry'],[503,'retry']]) {
    const mock = whatsappSender(config,async () => new Response(null,{status}));
    assert.deepEqual(await mock(job),{outcome});
  }
});

test('la función de Supabase separa las claves y comprueba la sesión antes de cada cambio', async t => {
  const fakeUrl = 'https://local.example.invalid';
  const session = app.services.auth.user(token);
  const exp = Math.floor(session.expiresAt/1000);
  const claims = { session_id:session.sessionId, exp };
  const jwt = 'test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.test';
  const tasks = [];
  let handle;
  const env = {
    SUPABASE_URL:fakeUrl, AGENDA_ORIGINS:origin,
    SUPABASE_SECRET_KEYS:'{"default":"sb_secret_prueba"}',
    SUPABASE_PUBLISHABLE_KEYS:'{"default":"sb_publishable_prueba"}',
    WA_PHONE_NUMBER_ID:'123',WA_TOKEN:'simulado',WA_GRAPH_VERSION:'v99.0',
    WA_PENDING:'prueba_pendiente',WA_CONFIRMED:'prueba_confirmada',WA_REMINDER:'prueba_recordatorio'
  };
  globalThis.Deno = { env:{toObject:() => env}, serve:fn => { handle = fn; } };
  globalThis.EdgeRuntime = { waitUntil:task => tasks.push(task) };
  t.after(() => { delete globalThis.Deno; delete globalThis.EdgeRuntime; });
  t.mock.method(globalThis,'fetch',async (url,{headers,body}) => {
    if (url.startsWith('https://graph.facebook.com/')) return Response.json({ messages:[{id:'prueba'}] });
    const path = url.slice(fakeUrl.length);
    if (path.startsWith('/rest/v1/rpc/')) {
      assert.equal(headers.get('apikey'),'sb_secret_prueba');
      return Response.json(await app.services.rpc(path.split('/').pop(),JSON.parse(body)));
    }
    assert.equal(headers.get('apikey'),'sb_publishable_prueba');
    if (path === '/auth/v1/token?grant_type=password') return Response.json({ access_token:jwt,user:{id:app.id} });
    if (headers.get('authorization') !== 'Bearer ' + jwt) return new Response(null,{status:401});
    if (path === '/auth/v1/user') return Response.json({id:app.id});
    if (path === '/auth/v1/logout?scope=local') {
      await app.services.auth.logout(token);
      return new Response(null,{status:204});
    }
    throw Error('Ruta inesperada');
  });
  await import('../functions/agenda/index.ts');
  const login = await call('admin/login',{email,password:app.password},{handle});
  assert.equal(login.expiresAt,exp*1000);
  const options = {token:login.token,handle};
  await call('admin/schedule',undefined,{ ...options, token:'invalido', status:401 });
  const slot = await call('admin/slots',{date:day,start:'08:30',end:'09:00'},{...options,status:201});
  const receipt = await book(person(slot),201,handle);
  assert.equal(receipt.demo,false);
  assert.equal(tasks.length,1);
  await Promise.all(tasks);
  const schedule = await call('admin/schedule',undefined,options);
  assert.equal(schedule.slots[0].request.notifications[0].state,'sent');
  await call('admin/logout',{},options);
  await call('admin/schedule',undefined,{ ...options,status:401 });
});
