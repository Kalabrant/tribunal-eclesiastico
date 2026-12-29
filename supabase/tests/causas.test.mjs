import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { demoOrigin, demoPassword, makeFixture } from './causas-local.mjs';

let app, coord, notary, vicar, a, b;
const pending = {name:'Asesor de prueba', email:'nuevo@example.invalid'};
const newPassword = 'Elegida-por-asesor-2027';

async function call(token, path, body, expected = 200, origin = demoOrigin) {
  const headers = { Origin:origin };
  const multipart = body instanceof FormData;
  if (!multipart) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await app.handle(new Request(demoOrigin + '/api/' + path,{
    headers, method:body === undefined ? 'GET' : 'POST', body:multipart ? body : JSON.stringify(body)
  }));
  const data = response.ok && path.endsWith('/download')
    ? new Uint8Array(await response.arrayBuffer()) : await response.json();
  assert.ok([expected].flat().includes(response.status), path + ' · ' + response.status + ' ' + (data.error || ''));
  assert.match(response.headers.get('cache-control') || '', /no-store/);
  if (data instanceof Uint8Array) assert.match(response.headers.get('content-disposition') || '', /^attachment/);
  return data;
}

const login = async (email, password = demoPassword) => (await call(null, 'login', {email,password})).token;
const list = token => call(token, 'cases');
const detail = (token, id, status) => call(token, 'cases/' + id, undefined, status);
const assign = (token, item, advisorId, status) => call(token,'cases/' + item.id + '/assign',
  { advisorId, revision:item.revision, reason:'Distribución de trabajo' }, status);
const access = (id, active) => call(coord, 'advisors/' + id + '/access', { active });
const createData = () => ({
  protocol:'PRUEBA-004', title:'Cuarta causa de ejemplo', year:2025, stage:'recibida', advisorId:app.profiles.asesora.id
});

before(async () => { app = await makeFixture(); });
after(async () => { await app?.db.close(); });
beforeEach(async () => {
  await app.reset();
  coord = await login(app.profiles.coordinacion.email);
  notary = await login(app.profiles.notaria.email);
  vicar = await login(app.profiles.vicario.email);
  a = await login(app.profiles.asesora.email);
  b = await login(app.profiles.asesorb.email);
});

test('ni un usuario público ni uno autenticado puede leer el esquema o invocar la RPC', async () => {
  for (const role of ['anon','authenticated']) {
    const result = await app.db.query(`select has_schema_privilege($1, 'causas', 'usage') as tables,
      has_function_privilege($1,'public.tribunal_causas(text,jsonb,uuid,uuid)','execute') as rpc,
      has_function_privilege($1,'public.tribunal_tablero(text,jsonb,uuid,uuid)','execute') as board,
      has_function_privilege($1,'public.tribunal_expedientes(text,jsonb,uuid,uuid)','execute') as files`, [role]);
    assert.deepEqual(result.rows[0], {tables:false, rpc:false, board:false, files:false});
  }
  const tables = await app.db.query(`select relname from pg_class where relnamespace='causas'::regnamespace
    and relkind='r' and not relrowsecurity`);
  assert.deepEqual(tables.rows,[]);
});

test('se exige una sesión vigente, del titular y con un perfil de causas', async () => {
  await call(null,'cases',undefined,401);
  await call(randomUUID(),'cases',undefined,401);
  await call(a,'cases',undefined,403,'https://otro.example');
  await call(null,'login',{email:app.profiles.asesora.email,password:'equivocada'},401);
  const {auth,rpc} = app.services;
  await auth.create('externo@example.invalid',demoPassword);
  await call(null,'login',{email:'externo@example.invalid',password:demoPassword},[401,403]);
  const {id,sessionId} = auth.user(a);
  const query = actor => rpc('tribunal_causas',{op:'list',data:{},actor,session_key:sessionId});
  assert.ok((await query(app.profiles.coordinacion.userId)).error);
  await call(a,'logout',{});
  await call(a,'cases',undefined,401);
  assert.ok((await query(id)).error);
});

test('cada asesor ve solo su expediente, incluso al consultar por identificador', async () => {
  const all = await list(coord);
  assert.equal(all.cases.length,3);
  assert.equal(all.cases.filter(c => !c.advisorId).length,1);
  assert.equal((await list(notary)).cases.length,3);
  assert.ok((await list(notary)).advisors.every(p=>!p.email && p.role==='asesor'));
  for (const [token,owner] of [[a,app.profiles.asesora],[b,app.profiles.asesorb]]) {
    const result = await list(token);
    assert.equal(result.cases.length,1);
    assert.deepEqual(result.advisors,[]);
    const own = result.cases[0];
    assert.equal(own.advisorId,owner.id);
    const record = await detail(token,own.id);
    assert.deepEqual(record.case,own);
    assert.deepEqual(record.history,[]);
    const missing = await detail(token,randomUUID(),404);
    for (const other of all.cases.filter(c=>c.id!==own.id)) {
      assert.deepEqual(await detail(token,other.id,404),missing);
      assert.ok(!JSON.stringify(result).includes(other.title));
    }
  }
});

test('los asesores no pueden modificar sus causas, suplantar al coordinador o gestionar usuarios', async () => {
  const [own] = (await list(a)).cases;
  await call(a,'cases',createData(),403);
  await assign(a,own,null,403);
  await call(a,'cases/'+own.id+'/stage',{revision:own.revision,stage:'archivada',reason:'No autorizado'},403);
  await call(a,'cases',{...createData(), actor:app.profiles.coordinacion.userId,
    session_key:app.services.auth.user(coord).sessionId, role:'coordinador'},[400,403]);
  const session = app.services.auth.user(a);
  const filtered = await app.services.rpc('tribunal_causas',{op:'list',actor:session.id,session_key:session.sessionId,
    data:{actor:app.profiles.coordinacion.userId,role:'coordinador',advisorId:app.profiles.asesorb.id}});
  assert.deepEqual(filtered.cases,[own]);
  for (const token of [a,notary]) {
    await call(token,'advisors',pending,403);
    await call(token,'advisors/'+app.profiles.asesorb.id+'/access',{active:false},403);
    await call(token,'advisors/'+app.profiles.asesorb.id+'/issue',{},403);
  }
  assert.equal((await list(coord)).cases.length,3);
  assert.deepEqual((await list(a)).cases,[own]);
  assert.equal((await list(b)).cases.length,1);
});

test('Notaría reasigna una causa y el asesor anterior pierde acceso con la sesión abierta', async () => {
  const [initial] = (await list(a)).cases;
  await assign(notary,initial,app.profiles.asesorb.id);
  assert.deepEqual((await list(a)).cases,[]);
  await detail(a,initial.id,404);
  assert.equal((await list(b)).cases.length,2);
  const updated = (await detail(b,initial.id)).case;
  assert.ok(updated.revision > initial.revision);
  await assign(coord,initial,null,409);
  const {history} = await detail(coord,initial.id);
  assert.ok(history.some(h=>h.fromName===app.profiles.asesora.name && h.toName===app.profiles.asesorb.name &&
    h.actorName===app.profiles.notaria.name && h.reason==='Distribución de trabajo'));
  await assign(coord,updated,null);
  await detail(b,initial.id,404);
  assert.equal((await detail(notary,initial.id)).case.advisorId,null);
});

test('el protocolo es único y los cambios de etapa no aceptan versiones obsoletas', async () => {
  const data = createData();
  await call(notary,'cases',{...data,advisorId:app.profiles.notaria.id},400);
  await call(notary,'cases',{...data,year:1800},400);
  await call(notary,'cases',{...data,stage:'desconocida'},400);
  await call(notary,'cases',data,201);
  await call(coord,'cases',{...data,protocol:data.protocol.toLowerCase()},409);
  const item = (await list(a)).cases.find(c=>c.protocol===data.protocol);
  const path = 'cases/' + item.id + '/stage';
  const stage = {revision:item.revision,stage:'estudio',reason:'Constancia verificada'};
  await call(notary,path,stage);
  await call(coord,path,{...stage,stage:'firmada'},409);
  assert.equal((await detail(a,item.id)).case.stage,'estudio');
});

test('una suspensión revoca las sesiones anteriores, aun después de reactivar al asesor', async () => {
  const {id,email} = app.profiles.asesora;
  const [item] = (await list(a)).cases;
  await access(id,false);
  await call(a,'cases',undefined,[401,403]);
  await detail(a,item.id,[401,403]);
  await call(null,'login',{email,password:demoPassword},[401,403]);
  await call(coord,'cases',createData(),400);
  await access(id,true);
  await call(a,'cases',undefined,[401,403]);
  assert.equal((await list(await login(email))).cases[0].id,item.id);
});

test('solo el destinatario con el último código puede activar su cuenta y ver lo que le asignaron', async () => {
  await call(coord,'advisors',pending,201);
  await call(coord,'advisors',pending,409);
  const advisor = (await list(coord)).advisors.find(u=>u.email===pending.email);
  assert.equal(advisor.activated,false);
  assert.equal(advisor.role,'asesor');
  const issue = () => call(coord,'advisors/'+advisor.id+'/issue',{});
  const first = await issue();
  const {code} = await issue();
  assert.ok(code && code!==first.code);
  assert.ok(!JSON.stringify(await list(coord)).includes(code));
  const unassigned = (await list(notary)).cases.find(c=>!c.advisorId);
  await assign(notary,unassigned,advisor.id);
  const credentials = {email:pending.email,code,password:newPassword};
  await call(null,'activate',{...credentials,password:'corta'},400);
  await call(null,'activate',{...credentials,code:first.code},[400,401,403]);
  await call(null,'activate',{...credentials,email:'otro@example.invalid'},[400,401,403]);
  await call(null,'activate',credentials);
  await call(null,'activate',credentials,[400,401,403,409]);
  const token = await login(pending.email,newPassword);
  assert.deepEqual((await list(token)).cases.map(c=>c.id),[unassigned.id]);
  assert.equal((await list(coord)).advisors.find(u=>u.id===advisor.id).activated,true);
  await call(coord,'advisors/'+advisor.id+'/issue',{},[400,403,409]);
});

test('el código no se guarda en claro y caduca o se invalida si se suspende la cuenta', async () => {
  await call(coord,'advisors',pending,201);
  const {id} = (await list(coord)).advisors.find(u=>u.email===pending.email);
  const issue = () => call(coord,'advisors/'+id+'/issue',{});
  const expired = await issue();
  const record = (await app.db.query('select * from causas.profiles where id=$1',[id])).rows[0];
  assert.match(record.activation_hash,/^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(record).replaceAll('-','').includes(expired.code.replaceAll('-','')));
  await app.db.query("update causas.profiles set activation_until=now()-interval '1 minute' where id=$1",[id]);
  const activate = code => call(null,'activate',{email:pending.email,code,password:newPassword},[400,401,403]);
  await activate(expired.code);
  const cancelled = await issue();
  await access(id,false);
  await access(id,true);
  await activate(cancelled.code);
  assert.equal((await list(coord)).advisors.find(u=>u.id===id).activated,false);
});

test('dos intentos simultáneos con el mismo código generan una sola cuenta', async () => {
  await call(coord,'advisors',pending,201);
  const {id} = (await list(coord)).advisors.find(u=>u.email===pending.email);
  const {code} = await call(coord,'advisors/'+id+'/issue',{});
  const activate = () => call(null,'activate',{email:pending.email,code,password:newPassword},[200,400]);
  const results = await Promise.all([activate(),activate()]);
  assert.equal(results.filter(r=>r.ok).length,1);
  const token = await login(pending.email,newPassword);
  assert.deepEqual((await list(token)).cases,[]);
});

test('el alta no altera la contraseña de otra cuenta Auth que use el mismo correo', async () => {
  const {auth} = app.services;
  const existing = await auth.create(pending.email,demoPassword);
  await call(coord,'advisors',pending,201);
  const {id} = (await list(coord)).advisors.find(u=>u.email===pending.email);
  const {code} = await call(coord,'advisors/'+id+'/issue',{});
  await call(null,'activate',{email:pending.email,code,password:newPassword},409);
  assert.equal(await auth.login(pending.email,newPassword),null);
  const session = await auth.login(pending.email,demoPassword);
  assert.equal(session.id,existing.id);
  await call(session.token,'cases',undefined,403);
});

// Las fechas y el corte mensual se calculan en Maracaibo, incluso cuando el
// equipo que ejecuta las pruebas está en otra zona horaria.
async function calendar() {
  const {rows} = await app.db.query(`
    select local_day::text as today, (local_day+1)::text as tomorrow, (local_day-1)::text as yesterday,
      to_char(local_day, 'YYYY-MM') as month,
      to_char(local_day - interval '1 month', 'YYYY-MM') as previous,
      to_char(local_day + interval '1 month', 'YYYY-MM') as following
    from (select (now() at time zone 'America/Caracas')::date as local_day) d`);
  return rows[0];
}
const progress = async (token, id, expected) =>
  call(token,'cases/'+id+'/progress',undefined,expected);
const addProgress = (token, id, body, expected=201) =>
  call(token,'cases/'+id+'/progress',body,expected);
const review = (token, id, expected) => call(token,'progress/'+id+'/review',{},expected);
const report = (token, month, advisor, expected) =>
  call(token,'reports/'+month+(advisor ? '/'+advisor : ''),undefined,expected);

test('el seguimiento requiere sesión, autorización y titularidad de la causa', async () => {
  const [item] = (await list(a)).cases;
  const {today,month} = await calendar();
  const body = {date:today,summary:'Citación recibida',nextStep:null,dueDate:null};
  await progress(null,item.id,401);
  await addProgress(null,item.id,body,401);
  await report(null,month,null,401);
  await addProgress(coord,item.id,body,403);
  await addProgress(notary,item.id,body,403);
  await addProgress(b,item.id,body,404);
  assert.deepEqual(await progress(b,item.id,404),await progress(b,randomUUID(),404));
  await addProgress(a,item.id,{...body,authorId:app.profiles.asesorb.id},400);
  assert.deepEqual((await progress(notary,item.id)).progress,[]);
  await access(app.profiles.asesora.id,false);
  await progress(a,item.id,403);
  await addProgress(a,item.id,body,403);
  await report(a,month,null,403);
});

test('se validan las fechas, los textos y el archivo antes de registrar un avance', async () => {
  const [item] = (await list(a)).cases;
  const {today,tomorrow} = await calendar();
  const body = {date:today,summary:'Preparación de anexos',nextStep:'Cotejar recibo',dueDate:tomorrow};
  for (const invalid of [
    {date:'2024-12-31'}, {date:'2025-02-29'}, {date:tomorrow},
    {summary:'  '}, {summary:'AB'}, {summary:'x'.repeat(801)}, {nextStep:'x'.repeat(201)},
    {nextStep:null}, {dueDate:'2025-02-29'}, {dueDate:'2024-12-31'}
  ]) await addProgress(a,item.id,{...body,...invalid},400);
  assert.deepEqual((await progress(coord,item.id)).progress,[]);
  await call(notary,'cases/'+item.id+'/stage',{revision:item.revision,stage:'archivada',reason:'Cierre de prueba'});
  await addProgress(a,item.id,body,400);
});

test('revisar un avance conserva la etapa, la fecha y el autor de la gestión', async () => {
  const [item] = (await list(a)).cases;
  const {today,tomorrow} = await calendar();
  const body = {date:today,summary:'Constancia verificada',nextStep:'Preparar citación',dueDate:tomorrow};
  await addProgress(a,item.id,body);
  const [entry] = (await progress(a,item.id)).progress;
  for (const [key,value] of Object.entries(body)) assert.equal(entry[key],value);
  assert.equal(entry.authorName,app.profiles.asesora.name);
  assert.ok(Date.parse(entry.recordedAt));
  assert.equal(entry.reviewedAt,null);
  await review(a,entry.id,403);
  await review(b,entry.id,403);
  await review(notary,entry.id);
  await review(coord,entry.id,409);
  const [done] = (await progress(coord,item.id)).progress;
  assert.ok(Date.parse(done.reviewedAt) >= Date.parse(entry.recordedAt));
  assert.deepEqual(done,{...entry,reviewedAt:done.reviewedAt,reviewerName:app.profiles.notaria.name});
  await addProgress(a,item.id,{date:today,summary:'Segunda gestión',nextStep:null,dueDate:null});
  const latest = (await progress(a,item.id)).progress;
  assert.equal(latest.length,2);
  assert.equal(latest[1].id,entry.id);
  await review(coord,latest[0].id);
  assert.equal((await detail(notary,item.id)).case.stage,item.stage);
});

test('el informe en curso usa el mes de registro y respeta los filtros del personal', async () => {
  const {month,previous,following} = await calendar();
  const [item] = (await list(a)).cases;
  const record = {date:previous+'-01', summary:'Gestión anotada al mes siguiente', nextStep:null,dueDate:null};
  await addProgress(a,item.id,record);
  const mine = await report(a,month);
  assert.equal(mine.month,month);
  assert.equal(mine.closed,false);
  assert.ok(Date.parse(mine.generatedAt));
  assert.deepEqual(mine.rows.map(row=>row.id),[item.id]);
  assert.equal(mine.rows[0].advisorId,app.profiles.asesora.id);
  assert.equal(mine.rows[0].advisorName,app.profiles.asesora.name);
  assert.equal(mine.rows[0].progress[0].summary,record.summary);
  assert.ok(!JSON.stringify(await report(b,month)).includes(record.summary));
  await report(a,month,app.profiles.asesorb.id,403);
  const general = await report(notary,month);
  assert.equal(general.rows.length,3);
  assert.equal(general.rows.filter(row=>row.advisorId===null).length,1);
  const filtered = await report(coord,month,app.profiles.asesora.id);
  assert.deepEqual(filtered.rows.map(row=>row.id),[item.id]);
  await report(coord,previous,null,404);
  await report(coord,following,null,400);
  await report(coord,'2026-13',null,400);
});

test('una reasignación oculta al nuevo asesor los avances del anterior', async () => {
  const {today,month} = await calendar();
  const [item] = (await list(a)).cases;
  const first = {date:today,summary:'Gestión privativa del primer asesor',nextStep:null,dueDate:null};
  await addProgress(a,item.id,first);
  await assign(coord,(await detail(coord,item.id)).case,app.profiles.asesorb.id);
  await progress(a,item.id,404);
  await addProgress(a,item.id,first,404);
  assert.deepEqual((await report(a,month)).rows,[]);
  assert.deepEqual((await progress(b,item.id)).progress,[]);
  await addProgress(b,item.id,{...first,summary:'Gestión del segundo asesor'});
  assert.equal((await progress(b,item.id)).progress.length,1);
  assert.ok(!JSON.stringify(await report(b,month)).includes(first.summary));
  assert.equal((await progress(notary,item.id)).progress.length,2);
  assert.ok(JSON.stringify(await report(coord,month)).includes(first.summary));
});

const closeMonth = async month => (await app.db.query(
  "select causas.close_month(($1 || '-01')::date) as closed",[month]
)).rows[0].closed;

// Simular el paso de mes en la copia de prueba, sin cambiar el reloj del equipo.
async function moveToPreviousMonth() {
  const timestamp = "(date_trunc('month',now() at time zone 'America/Caracas') - interval '15 days') at time zone 'America/Caracas'";
  await app.db.exec(`
    update causas.cases set created_at=${timestamp};
    update causas.history set recorded_at=${timestamp};
    update causas.progress set recorded_at=${timestamp};
  `);
}

test('el corte mensual no puede ejecutarse desde el cliente ni alterarse al reintentar', async () => {
  const {previous,month} = await calendar();
  for (const role of ['anon','authenticated']) {
    const privileges = (await app.db.query(`
      select has_function_privilege($1,'public.tribunal_seguimiento(text,jsonb,uuid,uuid)','execute') as rpc,
        has_function_privilege($1,'causas.close_month(date)','execute') as close_month,
        has_function_privilege($1,'causas.close_pending_months()','execute') as cron
    `,[role])).rows[0];
    assert.deepEqual(privileges,{rpc:false,close_month:false,cron:false});
  }
  const [item] = (await list(a)).cases;
  await addProgress(a,item.id,{date:previous+'-01', summary:'Antes del corte', nextStep:null,dueDate:null});
  const [entry] = (await progress(a,item.id)).progress;
  await moveToPreviousMonth();
  // La revisión y la fase cambiaron este mes, antes de generar la copia anterior.
  await review(coord,entry.id);
  await call(notary,'cases/'+item.id+'/stage',{revision:item.revision,stage:'estudio',reason:'Recepción del oficio'});
  assert.equal(await closeMonth(previous),true);
  const frozen = await report(coord,previous);
  assert.equal(frozen.month,previous);
  assert.equal(frozen.closed,true);
  assert.equal(frozen.rows.length,3);
  const row = frozen.rows.find(r=>r.id===item.id);
  assert.equal(row.stage,item.stage);
  assert.equal(row.progress[0].reviewedAt,null);
  assert.equal(row.progress[0].reviewerName,null);
  assert.deepEqual(frozen.rows.find(r=>r.protocol==='DEMO-002').progress,[]);
  const current = (await report(a,month)).rows[0];
  assert.equal(current.stage,'estudio');
  assert.deepEqual(current.progress,[]);
  await assign(coord,(await detail(coord,item.id)).case,null);
  assert.equal(await closeMonth(previous),false);
  const {rows} = await app.db.query('select command from cron.job');
  assert.equal(rows.length,1);
  assert.match(rows[0].command,/causas\.close_pending_months\(/);
  await app.db.exec(rows[0].command);
  assert.deepEqual(await report(notary,previous), frozen);
  assert.deepEqual((await report(a,previous)).rows,[]);
  assert.equal((await report(coord,month)).closed,false);
});

test('un cambio de titularidad anterior al cierre no concede informes históricos ajenos', async () => {
  const {previous,month} = await calendar();
  const [initial] = (await list(a)).cases;
  await moveToPreviousMonth();
  await assign(notary,initial,app.profiles.asesorb.id);
  await closeMonth(previous);
  assert.equal((await report(b,month)).rows.length,2);
  const old = await report(coord,previous,app.profiles.asesora.id);
  assert.deepEqual(old.rows.map(row=>row.id),[initial.id]);
  assert.equal(old.rows[0].advisorId,app.profiles.asesora.id);
  for (const token of [a,b]) {
    const visible = await report(token,previous);
    assert.ok(!JSON.stringify(visible).includes(initial.title));
    assert.ok(!JSON.stringify(visible).includes(initial.id));
  }
  assert.deepEqual((await report(b,previous)).rows.map(r=>r.protocol),['DEMO-002']);
});

test('el último segundo del mes anterior y la medianoche de Maracaibo caen en informes distintos', async () => {
  const {previous,month} = await calendar();
  const [item] = (await list(a)).cases;
  for (const summary of ['Última gestión','Primera gestión']) {
    await addProgress(a,item.id,{date:previous+'-01', summary, nextStep:null,dueDate:null});
  }
  await moveToPreviousMonth();
  await app.db.exec(`
    update causas.progress
       set recorded_at=(date_trunc('month',now() at time zone 'America/Caracas') at time zone 'America/Caracas')
         - case when summary='Última gestión' then interval '1 second' else interval '0 seconds' end
  `);
  await closeMonth(previous);
  const entries = async period => (await report(a,period)).rows[0].progress.map(e=>e.summary);
  assert.deepEqual(await entries(previous),['Última gestión']);
  assert.deepEqual(await entries(month),['Primera gestión']);
});

test('la causa archivada figura en el mes de su cierre y deja de contarse en el siguiente', async () => {
  const {previous,month} = await calendar();
  const [item] = (await list(a)).cases;
  await call(coord,'cases/'+item.id+'/stage',{revision:item.revision,stage:'archivada',reason:'Cierre del expediente'});
  await moveToPreviousMonth();
  await closeMonth(previous);
  assert.equal((await report(notary,previous)).rows.find(r=>r.id===item.id).stage,'archivada');
  assert.ok(!(await report(coord,month)).rows.some(r=>r.id===item.id));
});

test('la tarea diaria recupera un mes omitido sin cerrar el actual ni duplicar el anterior', async () => {
  const {month,previous} = await calendar();
  await moveToPreviousMonth();
  const {command} = (await app.db.query('select command from cron.job')).rows[0];
  await app.db.exec(`
    update causas.report_calendar set first_month=(date_trunc('month',now() at time zone 'America/Caracas')
      - interval '1 month')::date;
  `);
  try {
    await app.db.exec(command);
    await app.db.exec(command);
    const stored = await app.db.query("select to_char(month_start,'YYYY-MM') as month from causas.monthly_reports");
    assert.deepEqual(stored.rows,[{month:previous}]);
    assert.equal((await report(coord,previous)).rows.length,3);
    assert.equal((await report(coord,month)).closed,false);
  } finally {
    await app.db.exec("update causas.report_calendar set first_month=date_trunc('month',now() at time zone 'America/Caracas')::date");
  }
});

const monitor = (token,expected) => call(token,'monitor',undefined,expected);
const deadline = (token,id,body,expected=201) => call(token,'cases/'+id+'/deadlines',body,expected);
const complete = (token,id,expected) => call(token,'deadlines/'+id+'/complete',{},expected);
const boardRow = async (token,id) => (await monitor(token)).rows.find(row=>row.id===id);

test('el tablero exige sesión y respeta cada asignación y suspensión', async () => {
  await monitor(null,401);
  await monitor(randomUUID(),401);
  const {today} = await calendar();
  const all = await monitor(coord);
  assert.equal(all.today,today);
  assert.equal(all.rows.length,3);
  assert.equal(all.rows.filter(r=>!r.advisorId).length,1);
  assert.equal((await monitor(notary)).rows.length,3);
  for (const [token,owner] of [[a,app.profiles.asesora],[b,app.profiles.asesorb]]) {
    const {rows} = await monitor(token);
    const [item] = (await list(token)).cases;
    assert.deepEqual(rows.map(row=>row.id),[item.id]);
    assert.equal(rows[0].advisorId,owner.id);
    assert.equal(rows[0].protocol,item.protocol);
    assert.equal(rows[0].stage,item.stage);
    assert.equal(rows[0].inactivity,null);
    assert.equal(rows[0].lastActivity,today);
    assert.equal(rows[0].registrationOnly,true);
    assert.equal(rows[0].daysInactive,0);
    assert.deepEqual(rows[0].deadlines,[]);
  }
  await access(app.profiles.asesora.id,false);
  await monitor(a,403);
  await access(app.profiles.asesora.id,true);
  await monitor(a,403);
});

test('el Vicario Judicial solo consulta el tablero y no recibe notas, correos ni historial', async () => {
  const {today,month} = await calendar();
  const [item] = (await list(a)).cases;
  const summary = 'Texto reservado de prueba';
  await addProgress(a,item.id,{date:today,summary,nextStep:'Preparar oficio',dueDate:today});
  const [entry] = (await progress(a,item.id)).progress;
  const {rows} = await monitor(vicar);
  assert.equal(rows.length,3);
  const row = rows.find(r=>r.id===item.id);
  assert.equal(row.advisorName,app.profiles.asesora.name);
  assert.equal(row.pendingReviews,1);
  assert.equal(row.deadlines.length,1);
  for (const text of [summary,'@example.invalid','Registro inicial de la causa']) {
    assert.ok(!JSON.stringify(rows).includes(text));
  }
  await call(vicar,'cases',undefined,403);
  await detail(vicar,item.id,403);
  await progress(vicar,item.id,403);
  await report(vicar,month,null,403);
  await report(vicar,month,app.profiles.asesora.id,403);
  await call(vicar,'cases',createData(),403);
  await assign(vicar,item,null,403);
  await call(vicar,'cases/'+item.id+'/stage',{revision:item.revision,stage:'archivada',reason:'Cierre de prueba'},403);
  await addProgress(vicar,item.id,{date:today,summary},403);
  await review(vicar,entry.id,403);
  await deadline(vicar,item.id,{title:'Verificar oficio',dueDate:today},403);
  await complete(vicar,row.deadlines[0].id,403);
  await call(vicar,'advisors',pending,403);
  await call(vicar,'advisors/'+app.profiles.asesora.id+'/access',{active:false},403);
  await assign(coord,item,app.profiles.vicario.id,400);
  assert.equal((await boardRow(vicar,item.id)).pendingReviews,1);
  await review(notary,entry.id);
  assert.equal((await boardRow(vicar,item.id)).pendingReviews,0);
});

test('coordinación puede activar al vicario desde Equipo y revocar el acceso al tablero', async () => {
  const profile = {id:app.profiles.vicario.id,email:'vicario.nuevo@example.invalid'};
  // Simular el perfil que deja preparado el operador, aún sin cuenta de Auth.
  await app.db.query('update causas.profiles set user_id=null,email=$1 where id=$2',[profile.email,profile.id]);
  await monitor(vicar,403);
  await call(coord,'advisors',{...pending,role:'vicario'},400);
  await call(notary,'advisors/'+profile.id+'/issue',{},403);
  const member = (await list(coord)).advisors.find(p=>p.email===profile.email);
  assert.equal(member.role,'vicario');
  assert.equal(member.activated,false);
  assert.ok(!(await list(notary)).advisors.some(p=>p.id===member.id));
  const {code} = await call(coord,'advisors/'+member.id+'/issue',{});
  await call(null,'activate',{email:profile.email,code,password:newPassword});
  const token = await login(profile.email,newPassword);
  assert.equal((await call(token,'me')).profile.role,'vicario');
  assert.equal((await monitor(token)).rows.length,3);
  await call(token,'cases',undefined,403);
  await access(member.id,false);
  await monitor(token,403);
  await access(member.id,true);
  await monitor(token,403);
  assert.equal((await monitor(await login(profile.email,newPassword))).rows.length,3);
});

test('los plazos distinguen fechas pasadas, de hoy y futuras en Maracaibo', async () => {
  const {yesterday,today,tomorrow} = await calendar();
  const [item] = (await list(a)).cases;
  const body = {title:'Preparar notificación',dueDate:today};
  await deadline(null,item.id,body,401);
  assert.deepEqual(await deadline(b,item.id,body,404),await deadline(b,randomUUID(),body,404));
  for (const invalid of [
    {title:'   '},{dueDate:'2025-02-29'},{dueDate:'2024-12-31'},{dueDate:null},{authorId:app.profiles.asesorb.id}
  ]) await deadline(a,item.id,{...body,...invalid},400);
  assert.deepEqual((await boardRow(coord,item.id)).deadlines,[]);
  await deadline(a,item.id,body);
  await deadline(coord,item.id,{title:'Verificar decreto',dueDate:tomorrow});
  await deadline(notary,item.id,{title:'Confirmar entrega',dueDate:yesterday});
  for (const token of [a,coord,notary,vicar]) {
    const {deadlines} = await boardRow(token,item.id);
    assert.deepEqual(deadlines.map(d=>[d.dueDate,d.daysLeft]).sort(),[[yesterday,-1],[today,0],[tomorrow,1]]);
  }
  const task = (await boardRow(a,item.id)).deadlines.find(d=>d.dueDate===today);
  assert.equal(task.title,body.title);
  await complete(null,task.id,401);
  assert.deepEqual(await complete(b,task.id,404),await complete(b,randomUUID(),404));
  await complete(a,task.id);
  await complete(notary,task.id,409);
  assert.equal((await boardRow(vicar,item.id)).deadlines.length,2);
  assert.deepEqual((await detail(a,item.id)).case,item);
});

test('la fecha prevista de un avance genera un solo vencimiento sin duplicarlo al revisar', async () => {
  const {today,tomorrow} = await calendar();
  const [item] = (await list(a)).cases;
  const body = {date:today,summary:'Acta recibida',nextStep:'Cotejar recibo'};
  await addProgress(a,item.id,body);
  assert.deepEqual((await boardRow(coord,item.id)).deadlines,[]);
  await addProgress(a,item.id,{...body,dueDate:tomorrow});
  const [entry] = (await progress(a,item.id)).progress;
  const [task] = (await boardRow(a,item.id)).deadlines;
  assert.equal(task.title,body.nextStep);
  assert.equal(task.dueDate,tomorrow);
  await review(coord,entry.id);
  assert.deepEqual((await boardRow(a,item.id)).deadlines,[task]);
  await complete(notary,task.id);
  assert.deepEqual((await boardRow(a,item.id)).deadlines,[]);
  assert.equal((await progress(a,item.id)).progress[0].dueDate,tomorrow);
});

test('la reasignación retira el acceso y separa los pasos del asesor anterior de los institucionales', async () => {
  const {today} = await calendar();
  const [item] = (await list(a)).cases;
  const summary = 'Nota de prueba del primer asesor';
  const nextStep = 'Paso personal del primer asesor';
  const task = {title:'Plazo de Notaría',dueDate:today};
  await addProgress(a,item.id,{date:today,summary,nextStep,dueDate:today});
  await deadline(notary,item.id,task);
  const own = (await boardRow(a,item.id)).deadlines.find(d=>d.title===nextStep);
  await assign(notary,item,app.profiles.asesorb.id);
  assert.deepEqual((await monitor(a)).rows,[]);
  await deadline(a,item.id,task,404);
  await complete(a,own.id,404);
  await complete(b,own.id,404);
  const row = await boardRow(b,item.id);
  assert.ok(!JSON.stringify(row).includes(summary));
  assert.deepEqual(row.deadlines.map(d=>d.title),[task.title]);
  assert.equal((await boardRow(coord,item.id)).deadlines.length,2);
  await complete(coord,own.id);
});

test('archivar retira la causa y sus avisos de todos los tableros', async () => {
  const {today} = await calendar();
  const [item] = (await list(a)).cases;
  const task = {title:'Confirmar oficio',dueDate:today};
  await deadline(notary,item.id,task);
  await call(coord,'cases/'+item.id+'/stage',{revision:item.revision,stage:'archivada',reason:'Cierre de prueba'});
  for (const token of [a,coord,notary,vicar]) assert.equal(await boardRow(token,item.id),undefined);
  await deadline(a,item.id,task,400);
  await deadline(notary,item.id,task,400);
});

// En esta base efímera retrocedemos el registro hasta el final de un día de
// Maracaibo. Su fecha UTC ya corresponde al día siguiente.
async function backdateOpening(id,age) {
  const {rows:[{day,days}]} = await app.db.query(`
    select (local_day-$1::interval)::date::text as day,
      local_day - (local_day-$1::interval)::date as days
    from (select (now() at time zone 'America/Caracas')::date as local_day) d`,[age]);
  const time = "($2::date + time '23:59:59') at time zone 'America/Caracas'";
  await app.db.query('update causas.cases set created_at='+time+' where id=$1',[id,day]);
  await app.db.query('update causas.history set recorded_at='+time+' where case_id=$1 and revision=1',[id,day]);
  return {day,days};
}

test('la inactividad usa 30 días y meses de calendario sin alterar la etapa a los seis meses', async () => {
  const [item] = (await list(a)).cases;
  for (const [age,level] of [
    ['29 days',null],['30 days','30d'],['3 months','3m'],['5 months','5m'],['6 months','6m'],['7 months','6m']
  ]) {
    const {day,days} = await backdateOpening(item.id,age);
    const row = await boardRow(vicar,item.id);
    assert.equal(row.lastActivity,day);
    assert.equal(row.daysInactive,days);
    assert.equal(row.inactivity,level,age);
    assert.equal(row.stage,item.stage);
  }
  assert.deepEqual((await detail(a,item.id)).case,item);
});

test('la fecha de gestión y el cambio de etapa cuentan, pero la revisión y los trámites internos no', async () => {
  const {today} = await calendar();
  const [item] = (await list(a)).cases;
  await backdateOpening(item.id,'7 months');
  const date = (await app.db.query("select ((now() at time zone 'America/Caracas')::date-31)::text as day")).rows[0].day;
  await addProgress(a,item.id,{date,summary:'Actuación registrada con retraso'});
  const [entry] = (await progress(a,item.id)).progress;
  await review(notary,entry.id);
  await deadline(coord,item.id,{title:'Recoger constancia',dueDate:today});
  const [task] = (await boardRow(coord,item.id)).deadlines;
  await complete(notary,task.id);
  await assign(coord,item,app.profiles.asesorb.id);
  const pending = await boardRow(vicar,item.id);
  assert.equal(pending.registrationOnly,false);
  assert.equal(pending.lastActivity,date);
  assert.equal(pending.daysInactive,31);
  assert.equal(pending.inactivity,'30d');
  const {revision} = (await detail(coord,item.id)).case;
  await call(notary,'cases/'+item.id+'/stage',{revision,stage:'estudio',reason:'Inicio del estudio'});
  const updated = await boardRow(vicar,item.id);
  assert.equal(updated.lastActivity,today);
  assert.equal(updated.daysInactive,0);
  assert.equal(updated.inactivity,null);
});

// Páginas en blanco con referencias válidas. Las pruebas no leen documentos del equipo.
function samplePdf(count = 1) {
  const kids = Array.from({length:count},(_,i)=>(i+3)+' 0 R').join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count '+count+' /Kids ['+kids+'] >>',
    ...Array(count).fill('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>')
  ];
  let pdf = '%PDF-1.4\n';
  const size = objects.length+1;
  let xref = 'xref\n0 '+size+'\n0000000000 65535 f \n';
  for (const [index,content] of objects.entries()) {
    xref += String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf += (index+1)+' 0 obj\n'+content+'\nendobj\n';
  }
  pdf += xref+'trailer\n<< /Size '+size+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n';
  return new TextEncoder().encode(pdf);
}

const pdf = samplePdf();
const examplePdf = new File([pdf],'escaneo.pdf',{type:'application/pdf'});
const fileMeta = {title:'Escrito inicial',category:'inicio',reserved:false};
const hiddenMeta = {title:'Anexo reservado',category:'pruebas',reserved:true};
function fileForm(fields,file = examplePdf) {
  const form = new FormData();
  for (const [key,value] of Object.entries(fields)) form.append(key,String(value));
  form.append('file',file);
  return form;
}

const documents = async (token,id,status) =>
  (await call(token,'cases/'+id+'/documents',undefined,status)).documents;
const upload = (token,id,meta = fileMeta,status = 201,file) =>
  call(token,'cases/'+id+'/documents',fileForm(meta,file),status);
const download = (token,id,status) => call(token,'documents/'+id+'/download',undefined,status);
const editFile = (token,item,meta,status) =>
  call(token,'documents/'+item.id+'/edit',{...meta,revision:item.revision},status);
const issueScan = (token,id,meta = fileMeta,status = 201) =>
  call(token,'cases/'+id+'/scans',meta,status);
const checkScan = (scan,status) => call(null,'scans/check',{token:scan.token},status);
const sendScan = (scan,status = 201,file) =>
  call(null,'scans/upload',fileForm({token:scan.token},file),status);

test('el expediente privado distingue el contenido ordinario del reservado y autentica cada descarga', async () => {
  const [item] = (await list(a)).cases;
  await upload(a,item.id);
  await upload(notary,item.id,hiddenMeta);
  const all = await documents(coord,item.id);
  assert.equal(all.length,2);
  assert.deepEqual(await documents(notary,item.id),all);
  const [own] = await documents(a,item.id);
  const secret = all.find(d=>d.reserved);
  assert.deepEqual(await documents(a,item.id),[all.find(d=>!d.reserved)]);
  assert.equal(own.title,fileMeta.title);
  assert.equal(own.category,fileMeta.category);
  assert.equal(own.source,'upload');
  assert.equal(own.extension,'pdf');
  assert.equal(own.size,pdf.byteLength);
  assert.equal(own.authorName,app.profiles.asesora.name);
  assert.ok(Date.parse(own.createdAt));
  assert.equal(secret.title,hiddenMeta.title);
  assert.equal(app.services.storage.objects.size,2);
  for (const path of app.services.storage.objects.keys()) {
    assert.ok(!JSON.stringify(all).includes(path));
    assert.ok(!path.includes(item.protocol) && !path.includes(fileMeta.title));
  }
  assert.deepEqual(await download(a,own.id),pdf);
  assert.deepEqual(await download(notary,secret.id),pdf);
  assert.deepEqual(await download(coord,secret.id),pdf);
  assert.deepEqual(await download(a,secret.id,404),await download(a,randomUUID(),404));
  await upload(a,item.id,hiddenMeta,403);
  await issueScan(a,item.id,hiddenMeta,403);
  for (const [token,status] of [[null,401],[b,404],[vicar,403]]) {
    await documents(token,item.id,status);
    await download(token,own.id,status);
    await upload(token,item.id,fileMeta,status);
    await issueScan(token,item.id,fileMeta,status);
  }
  assert.equal((await documents(coord,item.id)).length,2);
});

test('solo el personal organiza el expediente y una reserva retira el acceso de inmediato', async () => {
  const [item] = (await list(a)).cases;
  await upload(a,item.id);
  const [doc] = await documents(a,item.id);
  for (const token of [a,b,vicar]) await editFile(token,doc,hiddenMeta,403);
  await editFile(notary,doc,hiddenMeta);
  await editFile(coord,doc,fileMeta,409);
  assert.deepEqual(await documents(a,item.id),[]);
  await download(a,doc.id,404);
  const [edited] = await documents(coord,item.id);
  assert.equal(edited.id,doc.id);
  assert.ok(edited.revision>doc.revision);
  assert.equal(edited.reserved,true);
  assert.equal(edited.title,hiddenMeta.title);
  assert.equal(edited.category,hiddenMeta.category);
  await editFile(coord,edited,{...fileMeta,category:'actuaciones'});
  assert.equal((await documents(a,item.id))[0].category,'actuaciones');
  assert.deepEqual(await download(a,doc.id),pdf);
  assert.equal(app.services.storage.objects.size,1);
  const {rows} = await app.db.query(
    'select actor_id,action,revision from causas.document_events where document_id=$1 order by recorded_at',[doc.id]
  );
  assert.deepEqual(rows.map(row=>[row.actor_id,row.action,row.revision]),[
    [app.profiles.asesora.id,'upload',1],
    [app.profiles.notaria.id,'edit',2],
    [app.profiles.coordinacion.id,'edit',3],
    [app.profiles.asesora.id,'download',3]
  ]);
});

test('las reglas de carga rechazan archivos falsos, metadatos indebidos y más de 10 MiB', async () => {
  const [item] = (await list(a)).cases;
  const oversized = new File([pdf,new Uint8Array(10*1024*1024)],'grande.pdf',{type:'application/pdf'});
  const invalidFiles = [
    new File([],'vacio.pdf',{type:'application/pdf'}),
    new File(['Texto plano'],'falso.pdf',{type:'application/pdf'}),
    new File([pdf],'imagen.jpg',{type:'image/jpeg'}),
    new File([pdf],'archivo.exe',{type:'application/pdf'}),
    oversized
  ];
  for (const file of invalidFiles) await upload(a,item.id,fileMeta,[400,413],file);
  for (const fields of [
    {title:'  '},{title:'a'.repeat(121)},{category:'inexistente'},{reserved:'no'},
    {caseId:randomUUID()},{authorId:app.profiles.coordinacion.id}
  ]) await upload(a,item.id,{...fileMeta,...fields},400);
  assert.deepEqual(await documents(coord,item.id),[]);
  assert.equal(app.services.storage.objects.size,0);
});

test('una imagen PNG válida se admite desde el expediente pero el QR exige PDF', async () => {
  const [item] = (await list(a)).cases;
  const bytes = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'
  ));
  const image = new File([bytes],'miniatura.png',{type:'image/png'});
  const scan = await issueScan(a,item.id);
  await sendScan(scan,400,image);
  await checkScan(scan);
  await upload(a,item.id,fileMeta,201,image);
  const [doc] = await documents(notary,item.id);
  assert.equal(doc.extension,'png');
  assert.deepEqual(await download(a,doc.id),bytes);
});

test('el QR no revela el expediente y solo acepta un PDF con los datos elegidos en el escritorio', async () => {
  const [item] = (await list(a)).cases;
  const scan = await issueScan(notary,item.id,hiddenMeta);
  assert.deepEqual(Object.keys(scan).sort(),['expiresAt','id','token']);
  assert.ok(scan.token.length>=32);
  const stored = (await app.db.query('select * from causas.scan_sessions where id=$1',[scan.id])).rows[0];
  assert.ok(stored.token_hash);
  assert.ok(!JSON.stringify(stored).includes(scan.token));
  const duration = Date.parse(scan.expiresAt)-Date.parse(stored.created_at);
  assert.ok(duration>=899000 && duration<=901000);
  assert.deepEqual(await checkScan(scan),{ok:true});
  await documents(scan.token,item.id,401);
  await sendScan(scan,400,new File(['No es un PDF'],'escaneo.pdf',{type:'application/pdf'}));
  await call(null,'scans/upload',fileForm({token:scan.token,caseId:randomUUID()}),400);
  assert.deepEqual(await checkScan(scan),{ok:true});
  assert.deepEqual(await sendScan(scan),{ok:true});
  await checkScan(scan,410);
  await sendScan(scan,410);
  const [doc] = await documents(coord,item.id);
  assert.equal(doc.source,'scan');
  assert.equal(doc.scanId,scan.id);
  assert.equal(doc.category,hiddenMeta.category);
  assert.equal(doc.title,hiddenMeta.title);
  assert.equal(doc.authorName,app.profiles.notaria.name);
  assert.equal(doc.reserved,true);
  assert.deepEqual(await documents(a,item.id),[]);
  assert.deepEqual(await download(notary,doc.id),pdf);
  assert.equal(app.services.storage.objects.size,1);
});

test('dos envíos simultáneos con el mismo QR dejan un único documento y un único archivo', async () => {
  const [item] = (await list(a)).cases;
  const scan = await issueScan(a,item.id);
  const results = await Promise.all([sendScan(scan,[201,410]),sendScan(scan,[201,410])]);
  assert.equal(results.filter(result=>result.ok).length,1);
  assert.equal((await documents(a,item.id)).length,1);
  assert.equal(app.services.storage.objects.size,1);
  await sendScan(scan,410);
});

test('el escáner admite hasta veinte páginas en una única entrega', async () => {
  const [item] = (await list(a)).cases;
  const scan = await issueScan(a,item.id);
  const pages = count => new File([samplePdf(count)],'escaneo.pdf',{type:'application/pdf'});
  await sendScan(scan,400,pages(21));
  await sendScan(scan,201,pages(20));
  const [doc] = await documents(a,item.id);
  assert.deepEqual(await download(a,doc.id),samplePdf(20));
});

test('un QR cancelado, caducado o emitido en una sesión ya cerrada deja de admitir cargas', async () => {
  const [item] = (await list(a)).cases;
  const cancelled = await issueScan(a,item.id);
  const cancel = (token,status) => call(token,'scans/'+cancelled.id+'/cancel',{},status);
  await cancel(b,[403,404]);
  assert.deepEqual(await checkScan(cancelled),{ok:true});
  await cancel(a);
  await checkScan(cancelled,410);
  await sendScan(cancelled,410);
  const expired = await issueScan(a,item.id);
  await app.db.query("update causas.scan_sessions set created_at=created_at-interval '16 minutes', expires_at=expires_at-interval '16 minutes' where id=$1",[expired.id]);
  await checkScan(expired,410);
  await sendScan(expired,410);
  const logout = await issueScan(a,item.id);
  await call(a,'logout',{});
  await checkScan(logout,410);
  await sendScan(logout,410);
  assert.deepEqual(await documents(notary,item.id),[]);
  assert.equal(app.services.storage.objects.size,0);
});

test('la reasignación y la suspensión invalidan el acceso al archivo y al escáner', async () => {
  const [item] = (await list(a)).cases;
  await upload(a,item.id);
  const [doc] = await documents(a,item.id);
  const before = await issueScan(a,item.id);
  await assign(coord,item,app.profiles.asesorb.id);
  await documents(a,item.id,404);
  await download(a,doc.id,404);
  await checkScan(before,410);
  await sendScan(before,410);
  assert.deepEqual(await download(b,doc.id),pdf);
  const after = await issueScan(b,item.id);
  await access(app.profiles.asesorb.id,false);
  await download(b,doc.id,403);
  await checkScan(after,410);
  await sendScan(after,410);
  await access(app.profiles.asesorb.id,true);
  await checkScan(after,410);
  assert.equal((await documents(notary,item.id)).length,1);
  assert.equal(app.services.storage.objects.size,1);
});

test('el archivo de la causa permite consultar los documentos y bloquea los cambios y escaneos', async () => {
  const [item] = (await list(a)).cases;
  await upload(a,item.id);
  const [doc] = await documents(a,item.id);
  const scan = await issueScan(notary,item.id);
  await call(coord,'cases/'+item.id+'/stage',{revision:item.revision,stage:'archivada',reason:'Archivo de prueba'});
  await checkScan(scan,410);
  await sendScan(scan,410);
  for (const token of [a,coord,notary]) {
    assert.deepEqual(await documents(token,item.id),[doc]);
    assert.deepEqual(await download(token,doc.id),pdf);
    await upload(token,item.id,fileMeta,400);
    await issueScan(token,item.id,fileMeta,400);
  }
  await editFile(coord,doc,hiddenMeta,400);
  assert.equal(app.services.storage.objects.size,1);
});

test('una avería de almacenamiento no deja referencias descargables sin archivo', async () => {
  const [item] = (await list(a)).cases;
  const scan = await issueScan(a,item.id);
  const {storage} = app.services;
  const put = storage.put;
  storage.put = async () => { throw Error('Avería de prueba'); };
  try {
    await upload(a,item.id,fileMeta,503);
    await sendScan(scan,503);
  } finally {
    storage.put = put;
  }
  assert.deepEqual(await documents(notary,item.id),[]);
  await checkScan(scan);
  await sendScan(scan);
  const [doc] = await documents(a,item.id);
  assert.deepEqual(await download(coord,doc.id),pdf);
});

test('si cambia el asesor durante la carga se retiran los bytes y se rechaza la entrega del QR', async () => {
  const [item] = (await list(a)).cases;
  const scan = await issueScan(a,item.id);
  const {storage} = app.services;
  const put = storage.put;
  storage.put = async (...args) => {
    await put(...args);
    await assign(notary,item,app.profiles.asesorb.id);
  };
  try {
    await sendScan(scan,410);
  } finally {
    storage.put = put;
  }
  assert.deepEqual(await documents(notary,item.id),[]);
  assert.equal(storage.objects.size,0);
  await checkScan(scan,410);
});
