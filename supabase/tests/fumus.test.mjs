import {after, before, beforeEach, test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {demoOrigin, demoPassword, makeFixture} from './causas-local.mjs';

let app, coord, notary, advisor, vicar, past, future, fields;

async function call(token, path, body, expected=200) {
  const headers={Origin:demoOrigin,'Content-Type':'application/json'};
  if (token) headers.Authorization='Bearer '+token;
  const handler=/^(admin\/|requests$|slots$)/.test(path) ? app.agenda : app.handle;
  const response=await handler(new Request(demoOrigin+'/api/'+path,{
    headers, method:body===undefined?'GET':'POST', body:JSON.stringify(body)
  }));
  assert.match(response.headers.get('cache-control') || '',/no-store/);
  const data=await response.json();
  assert.ok([expected].flat().includes(response.status),path+' · '+response.status+' '+(data.error||''));
  return data;
}

const login=async (profile,agenda=false,expected=200)=>(await call(null,agenda?'admin/login':'login',
  {email:app.profiles[profile].email,password:demoPassword},expected)).token;
const list=(token,options={},status)=>call(token,'fumus/list',options,status);
const detail=(token,id=past.id,status)=>call(token,'fumus/detail',{id},status);
const save=(token,item=past,data=fields,status)=>call(token,'fumus/save',
  {id:item.id,revision:item.revision??0,fields:data},status);
const opening=(item,overrides={})=>({
  id:item.id,revision:item.revision,protocol:'PRUEBA-F-01',title:'Causa de entrevista',
  advisorId:app.profiles.asesora.id,year:Number(past.date.slice(0,4)),...overrides
});
const openCase=(token,item,overrides,status=201)=>call(token,'fumus/open',opening(item,overrides),status);
const print=(token,{id,revision},status)=>call(token,'fumus/print',{id,revision},status);
const access=active=>call(coord,'advisors/'+app.profiles.notaria.id+'/access',{active});
const schedule=(token,status)=>call(token,'admin/schedule',undefined,status);
const decide=(token,id,action)=>call(token,'admin/requests/'+id,{action});

before(async()=>{ app=await makeFixture(); });
after(async()=>{ await app?.db.close(); });
beforeEach(async()=>{
  await app.reset();
  ({past,future}=app.appointments);
  [coord,notary,advisor,vicar]=await Promise.all([
    login('coordinacion'),login('notaria',true),login('asesora'),login('vicario')
  ]);
  fields={
    referredBy:'Remisión de prueba',name:past.name,birthDate:'1985-02-28',
    identity:'V-00000000',profession:'Docente',phone:past.phone,email:past.interview.email,
    address:'Domicilio de prueba',spouse:'Persona de ejemplo',parish:'Parroquia de prueba',
    diocese:'Arquidiócesis de Maracaibo',marriageDate:'2012-02-29',approximate:false,
    children:'2',civil:'si',notes:'Nota reservada de ejemplo.\nSegunda línea.'
  };
});

test('la ficha y la función de servidor no están expuestas a clientes públicos ni autenticados',async()=>{
  for (const role of ['anon','authenticated']) {
    const {rows}=await app.db.query(`select
      has_function_privilege($1,'public.tribunal_fumus(text,jsonb,uuid,uuid)','execute') as rpc,
      has_function_privilege($1,'agenda.admin_session(uuid,uuid)','execute') as auth,
      exists (select from pg_class where relnamespace='causas'::regnamespace and relname in ('fumus','fumus_events')
        and (not relrowsecurity or has_table_privilege($1,oid,'SELECT,INSERT,UPDATE,DELETE'))) as leak`,[role]);
    assert.deepEqual(rows,[{rpc:false,auth:false,leak:false}]);
  }
});

test('la activación de Notaría habilita Agenda y Fumus con una misma identidad',async()=>{
  const email='prueba-notaria@example.invalid';
  const {rows:[{id}]}=await app.db.query(`insert into causas.profiles(name,email,role)
    values ('Notaría nueva',$1,'notaria') returning id`,[email]);
  const {code}=await call(coord,'advisors/'+id+'/issue',{});
  const credentials={email,password:demoPassword};
  await call(null,'admin/login',credentials,401);
  await call(null,'activate',{...credentials,code});
  const {token}=await call(null,'admin/login',credentials);
  assert.ok((await schedule(token)).slots.some(s=>s.request?.id===past.id));
  assert.equal((await detail(token)).item.name,past.name);
  await call(token,'admin/logout',{});
  await detail(token,past.id,401);
});

test('Notaría confirma una cita y la abre en Fumus, sin duplicar permisos en agenda.admins',async()=>{
  assert.equal((await app.db.query('select user_id from agenda.admins')).rows[0].user_id,
    app.profiles.coordinacion.userId);
  const {pending}=app.appointments;
  await detail(notary,pending.id,404);
  assert.equal((await decide(notary,pending.id,'confirm')).status,'confirmed');
  const data=await detail(notary,pending.id);
  assert.equal(data.fields.name,pending.name);
  assert.equal(data.fields.civil,'no');
  assert.equal((await list(coord)).total,3);
  assert.ok((await schedule(await login('coordinacion',true))).slots.length);
});

test('la suspensión y la reactivación de Notaría invalidan las sesiones anteriores en ambos módulos',async()=>{
  const old=notary;
  // Incluso una autorización antigua otorgada de forma directa debe respetar la suspensión.
  await app.db.query('insert into agenda.admins values ($1)',[app.profiles.notaria.userId]);
  await access(false);
  await schedule(old,401);
  assert.deepEqual(await call(old,'fumus/access',{}),{allowed:false});
  await list(old,{},403);
  await login('notaria',true,401);
  await access(true);
  await schedule(old,401);
  await list(old,{},403);
  const fresh=await login('notaria');
  await schedule(fresh);
  await detail(fresh);
});

test('la sesión debe pertenecer al titular activo y conservar el correo confirmado',async()=>{
  const {auth,rpc}=app.services;
  const {id,sessionId}=auth.user(notary);
  const query=(name,actor,session_key)=>rpc(name,{
    op:name==='tribunal_agenda'?'authorized':'detail',actor,session_key,data:{id:past.id}
  });
  const denied=async()=>{
    for (const name of ['tribunal_agenda','tribunal_fumus']) {
      assert.equal((await query(name,id,sessionId)).error,'forbidden');
    }
  };
  for (const name of ['tribunal_agenda','tribunal_fumus']) {
    assert.equal((await query(name,id,auth.user(advisor).sessionId)).error,'forbidden');
  }
  await app.db.query('update auth.users set email_confirmed_at=null where id=$1',[id]);
  await denied();
  await app.db.query(`update auth.users set email_confirmed_at=now(),email='otro@example.invalid' where id=$1`,[id]);
  await denied();
  await app.db.query('update auth.users set email=$2 where id=$1',[id,app.profiles.notaria.email]);
  await detail(notary);
  await call(notary,'admin/logout',{});
  await denied();
});

test('un permiso exclusivo de Agenda no da acceso a los datos privados de la entrevista',async()=>{
  const email='agenda@example.invalid';
  const {id}=await app.services.auth.create(email,demoPassword);
  await app.db.query('insert into agenda.admins values ($1)',[id]);
  const {token}=await call(null,'admin/login',{email,password:demoPassword});
  await save(notary);
  const result=await schedule(token);
  assert.ok(result.slots.some(s=>s.request?.id===past.id));
  assert.ok(!JSON.stringify(result).includes(fields.identity));
  assert.deepEqual(await call(token,'fumus/access',{}),{allowed:false});
  await list(token,{},403);
  await detail(token,past.id,403);
});

test('el botón de Fumus se autoriza por sesión sin revelar datos de la cuenta ni de la ficha',async()=>{
  await call(null,'fumus/access',{},401);
  await call(randomUUID(),'fumus/access',{},401);
  await call(notary,'fumus/access',{role:'coordinador'},400);
  for (const token of [coord,notary,advisor,vicar]) {
    assert.deepEqual(await call(token,'fumus/access',{}),{allowed:token===coord || token===notary});
  }
});

test('ninguna operación de Fumus concede acceso a asesores, Vicario o visitantes',async()=>{
  const {item}=await save(notary);
  const operations={
    list:{},advisors:{},detail:{id:past.id},linked:{caseId:randomUUID()},
    save:{id:item.id,revision:item.revision,fields},open:opening(item),print:{id:item.id,revision:item.revision}
  };
  await login('asesora',true,401);
  await login('vicario',true,401);
  for (const token of [null,randomUUID(),advisor,vicar]) {
    const expected=[advisor,vicar].includes(token)?403:401;
    await schedule(token,401);
    for (const [op,data] of Object.entries(operations)) {
      const result=await call(token,'fumus/'+op,data,expected);
      assert.deepEqual(Object.keys(result),['error']);
    }
  }
});

test('el listado muestra solo confirmadas y permite encontrar nombre o código sin exponer la ficha',async()=>{
  const all=await list(notary);
  assert.equal(all.total,2);
  assert.deepEqual(all.items.map(it=>it.id).sort(),[past.id,future.id].sort());
  assert.deepEqual(all.items.find(it=>it.id===past.id),{
    id:past.id,code:past.code,name:past.name,date:past.date,start:past.start,status:'confirmed',
    revision:0,caseId:null,protocol:null
  });
  for (const query of ['elena',past.code.toLowerCase()]) {
    const page=await list(coord,{query,offset:0});
    assert.equal(page.total,1);
    assert.equal(page.items[0].id,past.id);
  }
  for (const key of ['pending','cancelled','rejected']) await detail(notary,app.appointments[key].id,404);
  await detail(coord,randomUUID(),404);
  const first=(await call(coord,'cases')).cases[0];
  assert.deepEqual(await call(coord,'fumus/linked',{caseId:first.id}),{linked:false});
  await call(coord,'fumus/detail',{caseId:first.id},404);
});

test('el llenado previo conserva el año aproximado y distingue divorcio en trámite de finalizado',async()=>{
  const draft=await detail(notary);
  assert.deepEqual(draft.fields,{
    name:past.name,phone:past.phone,email:past.interview.email,diocese:'Arquidiócesis de Maracaibo',
    marriageDate:'2012',approximate:true,civil:'si',referredBy:'',birthDate:'',identity:'',
    profession:'',address:'',spouse:'',parish:'',children:'',notes:''
  });
  assert.equal(draft.hints.year,'2012');
  assert.equal(draft.hints.topic,'orientacion');
  assert.equal((await detail(coord,future.id)).fields.civil,'no');
  await app.db.query("update agenda.requests set interview='{}' where id=$1",[past.id]);
  const blank=await detail(coord);
  for (const key of ['email','civil','marriageDate','diocese']) assert.equal(blank.fields[key],'');
  assert.equal(blank.fields.approximate,false);
  assert.equal((await app.db.query('select count(*)::int as n from causas.fumus')).rows[0].n,0);
});

test('las consultas son POST y rechazan filtros de acceso y parámetros ajenos a la operación',async()=>{
  await call(notary,'fumus/list',undefined,[400,404,405]);
  await call(notary,'fumus/detail?id='+past.id,{},400);
  const item={id:past.id,revision:0};
  for (const [op,data] of [
    ['list',{actor:app.profiles.coordinacion.userId}],['list',{offset:-1}],
    ['list',{query:23}],['list',{offset:1.5}],['list',{offset:'0'}],
    ['detail',{id:past.id,caseId:randomUUID()}],['detail',{}],['detail',{id:'x'}],
    ['advisors',{active:false}],['print',{...item,revision:'1'}],
    ['save',{...item,fields,caseId:randomUUID()}],['save',{...item,fields,revision:-1}],
    ['open',opening(item,{stage:'archivada'})],['open',opening(item,{advisorId:'x'})]
  ]) await call(notary,'fumus/'+op,data,400);
});

test('la ficha no admite campos desconocidos, valores inválidos ni fechas incoherentes con la cita',async()=>{
  for (const change of [
    {name:' '},{name:'X'.repeat(101)},{phone:'123'},{email:'sin-arroba'},
    {civil:'quizá'},{children:'100'},{children:'-2'},{children:2},{spouse:null},
    {notes:'A'.repeat(1001)},{notes:'<em>texto</em>'},{approximate:'si'},{age:'35'},
    {birthDate:'2001-02-29'},{birthDate:'2099-01-01'},{marriageDate:'2024-02-31'},
    {marriageDate:'2013',approximate:false},{marriageDate:'2099',approximate:true},
    {marriageDate:'1984',approximate:true},{marriageDate:'1985-01-01'},{marriageDate:'2099-03-22'}
  ]) await save(notary,past,{...fields,...change},400);
  assert.equal((await detail(coord)).item.revision,0);
  assert.equal((await app.db.query('select count(*)::int as n from causas.fumus_events')).rows[0].n,0);
  const {fields:draft}=await detail(coord);
  assert.deepEqual((await save(notary,past,draft)).fields,draft);
});

test('impresión y apertura exigen una ficha guardada y la revisión vigente',async()=>{
  const draft=(await detail(notary)).item;
  await print(notary,draft,409);
  await openCase(notary,draft,{},409);
  const first=await save(notary);
  assert.equal(first.item.revision,1);
  assert.deepEqual(first,await detail(coord));
  assert.deepEqual(first,await print(coord,first.item));
  const edited={...fields,name:'Elena Corregida',children:'0'};
  const second=await save(coord,first.item,edited);
  assert.equal(second.item.revision,2);
  assert.deepEqual(second.fields,edited);
  await save(notary,first.item,fields,409);
  await print(notary,first.item,409);
  await openCase(notary,first.item,{},409);
  assert.deepEqual(await detail(notary),second);
  assert.equal((await list(notary,{query:'corregida'})).items[0].name,edited.name);
  const entry=(await schedule(notary)).slots.find(s=>s.request?.id===past.id);
  assert.equal(entry.request.name,past.name);
  assert.deepEqual(entry.request.interview,past.interview);
  assert.equal((await call(notary,'cases')).cases.length,3);
  const {rows}=await app.db.query('select action,actor_id,revision from causas.fumus_events order by recorded_at');
  assert.deepEqual(rows,[
    {action:'save',actor_id:app.profiles.notaria.id,revision:1},
    {action:'print',actor_id:app.profiles.coordinacion.id,revision:1},
    {action:'save',actor_id:app.profiles.coordinacion.id,revision:2}
  ]);
});

test('una cita futura admite preparación, una cancelada conserva la ficha de solo lectura',async()=>{
  const saved=await save(notary,future,(await detail(notary,future.id)).fields);
  await openCase(notary,saved.item,{},409);
  await decide(notary,future.id,'cancel');
  const current=await detail(coord,future.id);
  assert.equal(current.item.status,'cancelled');
  assert.deepEqual(current.fields,saved.fields);
  assert.deepEqual((await list(notary,{query:future.code})).items,[current.item]);
  await save(notary,current.item,fields,409);
  await openCase(coord,current.item,{},409);
  assert.deepEqual(await print(notary,current.item),current);
  assert.equal((await call(coord,'cases')).cases.length,3);
});

test('abrir una causa crea un único vínculo sin conceder al asesor la ficha ni sus datos',async()=>{
  const {item}=await save(notary);
  const result=await openCase(notary,item,{protocol:'prueba-f-01'});
  assert.equal(result.item.revision,2);
  assert.equal(result.item.protocol,'PRUEBA-F-01');
  assert.ok(result.item.caseId);
  assert.deepEqual(await call(notary,'fumus/linked',{caseId:result.item.caseId}),{linked:true});
  assert.deepEqual(result,await call(coord,'fumus/detail',{caseId:result.item.caseId}));
  assert.deepEqual([result.item],(await list(coord,{query:'prueba-f-01'})).items);
  await openCase(coord,result.item,{protocol:'OTRA-CAUSA'},409);
  assert.equal((await call(coord,'cases')).cases.length,4);
  const path='cases/'+result.item.caseId;
  const entry=await call(advisor,path);
  assert.equal(entry.case.stage,'recibida');
  assert.equal(entry.case.advisorId,app.profiles.asesora.id);
  assert.equal((await call(notary,path)).history.length,1);
  await call(advisor,'fumus/detail',{caseId:result.item.caseId},403);
  const files=await call(advisor,path+'/documents');
  const matches=await call(advisor,'documents/search',{query:'reservada'});
  assert.equal(matches.total,0);
  for (const result of [entry,files,matches,await call(advisor,'cases'),await schedule(notary)]) {
    for (const key of ['notes','identity','address','spouse']) assert.ok(!JSON.stringify(result).includes(fields[key]));
  }
  const corrected=await save(coord,result.item,{...fields,notes:'Revisión posterior'});
  assert.equal(corrected.item.caseId,result.item.caseId);
  assert.equal(corrected.item.revision,3);
  const {rows}=await app.db.query("select actor_id,revision from causas.fumus_events where action='open'");
  assert.deepEqual(rows,[{actor_id:app.profiles.notaria.id,revision:2}]);
});

test('protocolo repetido o asesor no válido dejan la ficha intacta y permiten reintentar',async()=>{
  const draft=await save(coord);
  await openCase(notary,draft.item,{protocol:'DEMO-001'},409);
  await openCase(notary,draft.item,{advisorId:app.profiles.notaria.id},400);
  await call(coord,'advisors/'+app.profiles.asesora.id+'/access',{active:false});
  await openCase(notary,draft.item,{},400);
  const available=await call(notary,'fumus/advisors',{});
  assert.deepEqual(available.advisors,[{id:app.profiles.asesorb.id,name:app.profiles.asesorb.name}]);
  assert.deepEqual(await detail(coord),draft);
  assert.equal((await call(notary,'cases')).cases.length,3);
  const result=await openCase(notary,draft.item,{advisorId:null});
  assert.equal((await call(coord,'cases/'+result.item.caseId)).case.advisorId,null);
});

test('dos guardados o aperturas desde la misma revisión no sobrescriben ni duplican la causa',async()=>{
  const writes=await Promise.all([save(coord,past,fields,[200,409]),
    save(notary,past,{...fields,children:'0'},[200,409])]);
  assert.equal(writes.filter(r=>r.error).length,1);
  const saved=writes.find(r=>r.item);
  assert.deepEqual(await detail(notary),saved);
  const opens=await Promise.all([openCase(coord,saved.item,{},[201,409]),
    openCase(notary,saved.item,{protocol:'OTRA-CAUSA'},[201,409])]);
  assert.equal(opens.filter(r=>r.error).length,1);
  assert.deepEqual(await detail(coord),opens.find(r=>r.item));
  assert.equal((await call(coord,'cases')).cases.length,4);
});

test('el listado pagina las entrevistas en grupos de 25 sin repetir ni omitir solicitudes',async()=>{
  await app.db.exec(`
    with slots as (
      insert into agenda.slots(starts_at,ends_at)
      select starts_at - n * interval '1 week',ends_at - n * interval '1 week'
      from agenda.slots cross join generate_series(1,25) n
      where starts_at < now()
      returning id
    )
    insert into agenda.requests(request_key,slot_id,name,phone,consent,status)
    select gen_random_uuid(),id,'Solicitud de página','+12025550180',false,'confirmed' from slots
  `);
  const first=await list(coord);
  const second=await list(notary,{offset:25});
  assert.equal(first.total,27);
  assert.equal(second.total,27);
  assert.equal(first.items.length,25);
  assert.equal(second.items.length,2);
  assert.equal(new Set([...first.items,...second.items].map(r=>r.id)).size,27);
  assert.equal((await list(coord,{query:'pagina'})).total,25);
});
