import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { demoOrigin, demoPassword, makeFixture } from './causas-local.mjs';

let app, coord, notary, a, b;
const pending = {name:'Asesor de prueba', email:'nuevo@example.invalid'};
const newPassword = 'Elegida-por-asesor-2027';

async function call(token, path, body, expected = 200, origin = demoOrigin) {
  const headers = { 'Content-Type':'application/json', Origin:origin };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await app.handle(new Request(demoOrigin + '/api/' + path,{
    headers, method:body === undefined ? 'GET' : 'POST', body:JSON.stringify(body)
  }));
  const data = await response.json();
  assert.ok([expected].flat().includes(response.status), path + ' · ' + response.status + ' ' + (data.error || ''));
  assert.match(response.headers.get('cache-control') || '', /no-store/);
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
  a = await login(app.profiles.asesora.email);
  b = await login(app.profiles.asesorb.email);
});

test('ni un usuario público ni uno autenticado puede leer el esquema o invocar la RPC', async () => {
  for (const role of ['anon','authenticated']) {
    const result = await app.db.query(`select has_schema_privilege($1, 'causas', 'usage') as tables,
      has_function_privilege($1,'public.tribunal_causas(text,jsonb,uuid,uuid)','execute') as rpc`, [role]);
    assert.deepEqual(result.rows[0], {tables:false, rpc:false});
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
    select local_day::text as today, (local_day+1)::text as tomorrow,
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
