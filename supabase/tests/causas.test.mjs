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
