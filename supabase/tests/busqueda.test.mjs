import {after, before, beforeEach, test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {demoOrigin, demoPassword, makeFixture} from './causas-local.mjs';

let app, coord, notary, vicar, a, b, first, second, unassigned;

async function call(token, path, body, expected=200) {
  const headers={Origin:demoOrigin};
  const multipart=body instanceof FormData;
  if (token) headers.Authorization='Bearer '+token;
  if (!multipart) headers['Content-Type']='application/json';
  const response=await app.handle(new Request(demoOrigin+'/api/'+path,{
    method:body===undefined?'GET':'POST',headers,body:multipart?body:JSON.stringify(body)
  }));
  assert.match(response.headers.get('cache-control') || '',/no-store/);
  const data=response.ok && path.endsWith('/download') ? new Uint8Array(await response.arrayBuffer()) : await response.json();
  assert.ok([expected].flat().includes(response.status),path+' · '+response.status+' '+(data.error||''));
  return data;
}

// Hojas de prueba en blanco. La API recibe por separado el texto reconocido.
function sample(count) {
  const refs=Array.from({length:count},(_,i)=>(i+3)+' 0 R');
  const objects=['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count '+count+' /Kids ['+refs.join(' ')+'] >>',
    ...refs.map(()=>'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>')];
  let pdf='%PDF-1.4\n';
  let xref='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
  for (const [i,entry] of objects.entries()) {
    xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf+=(i+1)+' 0 obj\n'+entry+'\nendobj\n';
  }
  return new File([pdf,xref,'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n'],
    'prueba.pdf',{type:'application/pdf'});
}

const metadata=(title='Escrito',reserved=false)=>({title,category:'actuaciones',reserved});
function form(fields,pages) {
  const body=new FormData();
  body.append('file',sample(Array.isArray(pages) && pages.length ? pages.length : 1));
  for (const [k,v] of Object.entries(fields)) body.append(k,String(v));
  if (pages!==undefined) body.append('pages',JSON.stringify(pages));
  return body;
}
const upload=(token,item,pages,title,reserved)=>call(token,'cases/'+item.id+'/documents',form(metadata(title,reserved),pages),201);
const files=async item=>(await call(coord,'cases/'+item.id+'/documents')).documents;
const search=(token,query,offset)=>call(token,'documents/search',{query,offset});
const pending=(token,offset=0)=>call(token,'documents/pending',{offset});
const index=(token,id,pages,status)=>call(token,'documents/'+id+'/index',{pages},status);
const login=async profile=>(await call(null,'login',{email:app.profiles[profile].email,password:demoPassword})).token;
const assign=(item,advisorId)=>call(coord,'cases/'+item.id+'/assign',{advisorId,revision:item.revision,reason:'Cambio de asesor'});
const access=active=>call(coord,'advisors/'+app.profiles.asesora.id+'/access',{active});
const issue=(token,item,reserved=false)=>call(token,'cases/'+item.id+'/scans',metadata('Copia de prueba',reserved),201);

before(async()=>{ app=await makeFixture(); });
after(async()=>{ await app?.db.close(); });
beforeEach(async()=>{
  await app.reset();
  [coord,notary,vicar,a,b]=await Promise.all(['coordinacion','notaria','vicario','asesora','asesorb'].map(login));
  [first,second,unassigned]=(await call(coord,'cases')).cases;
});

test('el índice y la RPC quedan fuera del alcance directo de los clientes',async()=>{
  for (const role of ['anon','authenticated']) {
    const {rows}=await app.db.query(`select
      has_schema_privilege($1,'causas','usage') as schema,
      has_function_privilege($1,'public.tribunal_busqueda(text,jsonb,uuid,uuid)','execute') as rpc,
      exists (select from pg_class where relnamespace='causas'::regnamespace and relkind='r'
        and (not relrowsecurity or has_table_privilege($1,oid,'SELECT,INSERT,UPDATE,DELETE'))) as leak`,[role]);
    assert.deepEqual(rows,[{schema:false,rpc:false,leak:false}]);
  }
});

test('la búsqueda exige POST, un perfil habilitado y una sesión propia y vigente',async()=>{
  const data={query:'prueba'};
  for (const token of [null,randomUUID()]) await call(token,'documents/search',data,401);
  await call(a,'documents/search',undefined,[400,404,405]);
  await call(a,'documents/search?query=prueba',undefined,400);
  await call(vicar,'documents/search',data,403);
  const {id,sessionId}=app.services.auth.user(a);
  const rpc=actor=>app.services.rpc('tribunal_busqueda',{op:'search',actor,session_key:sessionId,data});
  assert.equal((await rpc(app.profiles.coordinacion.userId)).error,'forbidden');
  await call(a,'logout',{});
  await call(a,'documents/search',data,401);
  assert.equal((await rpc(id)).error,'forbidden');
});

test('se rechazan filtros de acceso del cliente, términos vacíos y paginación inválida',async()=>{
  const query='escrito';
  for (const payload of [{},{query:23},{query:' '},{query:'x'},{query:'!%!?'},{query:'a'.repeat(101)},
    {query,offset:-1},{query,offset:1.5},{query,offset:'0'},{query,offset:1000001},
    {query,actor:app.profiles.coordinacion.userId},{query,advisorId:app.profiles.asesorb.id},
    {query,reserved:true},{query,role:'coordinador'}]) {
    await call(a,'documents/search',payload,400);
  }
});

test('la RPC aplica la identidad de la sesión aunque los argumentos simulen otro cargo',async()=>{
  await upload(a,first,['Copia verificable']);
  await upload(coord,first,['Copia reservada'],'Privado',true);
  await upload(b,second,['Copia externa']);
  await upload(coord,first,undefined,'Anexo pendiente',true);
  const [doc]=(await pending(notary)).documents;
  const rpc=(token,op,data)=>{
    const {id,sessionId}=app.services.auth.user(token);
    return app.services.rpc('tribunal_busqueda',{op,actor:id,session_key:sessionId,data:{
      role:'notaria',advisorId:app.profiles.asesorb.id,manager:true,...data
    }});
  };
  assert.deepEqual(await rpc(a,'search',{query:'copia'}),await search(a,'copia'));
  for (const token of [a,b,vicar]) {
    assert.equal((await rpc(token,'pending',{})).error,'forbidden');
    assert.equal((await rpc(token,'index',{id:doc.id,pages:['Anotación indebida']})).error,'forbidden');
  }
  assert.equal((await rpc(vicar,'search',{query:'copia'})).error,'forbidden');
  assert.equal((await pending(notary)).total,1);
});

test('cada asesor ve solo su contenido, sin fragmentos, nombres ni recuentos ajenos',async()=>{
  await upload(a,first,['Copia de biblioteca']);
  const visible=await search(a,'biblioteca');
  assert.equal(visible.total,1);
  assert.equal(visible.pending,0);
  assert.equal(visible.unreadable,0);
  await upload(coord,first,['Biblioteca de uso interno'],'Anexo reservado',true);
  await upload(b,second,['Biblioteca de la otra causa']);
  await upload(notary,unassigned,['Biblioteca del archivo']);
  await upload(notary,first,undefined,'Pendiente protegido',true);
  await upload(coord,second,['']);
  assert.deepEqual(await search(a,'biblioteca'),visible);
  assert.equal((await search(a,'reservado')).total,0);
  assert.equal((await search(a,'interno')).total,0);
  const other=await search(b,'biblioteca');
  assert.equal(other.total,1);
  assert.equal(other.unreadable,1);
  assert.equal(other.results[0].caseId,second.id);
  for (const token of [coord,notary]) {
    const found=await search(token,'biblioteca');
    assert.equal(found.total,4);
    assert.equal(found.results.filter(doc=>doc.reserved).length,1);
    assert.equal(found.pending,1);
    assert.equal(found.unreadable,1);
  }
});

test('la coincidencia informa la página, admite tildes y conserva la diferencia entre año y ano',async()=>{
  await upload(a,first,['Recepción inicial','La NOTARÍA confirmó la recepción del año 2027','Acta de recepción']);
  const [doc]=await files(first);
  const result=await search(a,'RECEPCION notaria');
  assert.equal(result.total,1);
  const hit=result.results[0];
  assert.equal(hit.id,doc.id);
  assert.equal(hit.caseId,first.id);
  assert.equal(hit.caseTitle,first.title);
  assert.equal(hit.protocol,first.protocol);
  assert.equal(hit.title,doc.title);
  assert.equal(hit.extension,'pdf');
  assert.equal(hit.category,doc.category);
  assert.equal(hit.page,2);
  assert.match(hit.snippet,/recepci[oó]n/i);
  assert.equal((await search(a,'año 2027')).total,1);
  assert.equal((await search(a,'ano')).total,0);
  assert.equal((await search(a,'inicial confirmó')).total,0);
  assert.equal((await search(a,'recepción')).results.length,1);
  assert.equal((await search(a,'escrito')).results[0].page,null);
});

test('la reserva y la reasignación se aplican de inmediato sin volver a indexar',async()=>{
  await upload(a,first,['Inventario del legajo']);
  const [doc]=await files(first);
  const edit=(revision,reserved)=>call(notary,'documents/'+doc.id+'/edit',
    {...metadata(reserved?'Resguardo':'Copia pública',reserved),revision});
  assert.equal((await search(a,'legajo')).total,1);
  await edit(doc.revision,true);
  assert.equal((await search(a,'legajo')).total,0);
  await call(a,'documents/'+doc.id+'/download',undefined,404);
  assert.equal((await search(coord,'legajo')).results[0].title,'Resguardo');
  await edit((await files(first))[0].revision,false);
  assert.equal((await search(a,'legajo')).total,1);
  assert.equal((await search(a,'escrito')).total,0);
  await assign(first,app.profiles.asesorb.id);
  assert.equal((await search(a,'legajo')).total,0);
  assert.equal((await search(b,'legajo')).results[0].id,doc.id);
  await call(a,'documents/'+doc.id+'/download',undefined,404);
});

test('suspender el perfil invalida incluso las sesiones previas a su reactivación',async()=>{
  await upload(a,first,['Actuación registrada']);
  await access(false);
  await call(a,'documents/search',{query:'actuacion'},403);
  await access(true);
  await call(a,'documents/search',{query:'actuacion'},403);
  assert.equal((await search(await login('asesora'),'actuacion')).total,1);
});

test('un documento anterior o archivado solo admite una indexación por el personal autorizado',async()=>{
  await upload(coord,first,undefined,'Testimonio');
  const [doc]=await files(first);
  const download=()=>call(coord,'documents/'+doc.id+'/download');
  const bytes=await download();
  assert.equal((await search(a,'testimonio')).pending,1);
  assert.equal((await pending(notary)).documents[0].id,doc.id);
  for (const [token,status] of [[null,401],[vicar,403],[a,403],[b,403]]) {
    await call(token,'documents/pending',{offset:0},status);
    await index(token,doc.id,['Texto ajeno'],status);
  }
  await index(coord,randomUUID(),['No existe'],404);
  await index(coord,doc.id,[],400);
  await index(coord,doc.id,['Nulo\u0000incrustado'],400);
  await call(notary,'documents/'+doc.id+'/index',{id:doc.id,pages:['Entrada inválida']},400);
  await call(coord,'cases/'+first.id+'/stage',{revision:first.revision,stage:'archivada',reason:'Cierre de prueba'});
  await index(notary,doc.id,['Contenido recuperado']);
  await index(coord,doc.id,['Reemplazo indebido'],409);
  assert.equal((await pending(coord)).total,0);
  assert.equal((await search(a,'recuperado')).total,1);
  assert.equal((await search(a,'reemplazo')).total,0);
  assert.deepEqual(await download(),bytes);
  assert.deepEqual(await files(first),[doc]);
});

test('dos indexaciones simultáneas del mismo archivo no mezclan ni reemplazan sus páginas',async()=>{
  await upload(coord,first,undefined,'Acta pendiente');
  const [doc]=await files(first);
  const responses=await Promise.all([
    index(notary,doc.id,['Transcripción primera'],[200,409]),
    index(coord,doc.id,['Transcripción segunda'],[200,409])
  ]);
  assert.equal(responses.filter(r=>r.ok).length,1);
  const hit=await search(a,'transcripcion');
  assert.equal(hit.total,1);
  assert.equal(hit.pending,0);
  assert.match(hit.results[0].snippet,/^Transcripción (primera|segunda)$/);
});

test('un QR de un solo uso guarda el texto junto con la reserva y no permite buscar',async()=>{
  const {token}=await issue(notary,first,true);
  const send=status=>call(null,'scans/upload',form({token},['Hoja inicial','Recaudo privado']),status);
  await call(token,'documents/search',{query:'privado'},401);
  assert.deepEqual(await send(201),{ok:true});
  await send(410);
  assert.equal((await search(a,'recaudo')).total,0);
  const found=await search(coord,'recaudo');
  assert.equal(found.total,1);
  assert.equal(found.results[0].page,2);
  assert.equal(found.results[0].reserved,true);
  assert.equal(found.results[0].id,(await files(first))[0].id);
});

test('los textos inválidos no consumen el QR ni crean documentos o índices parciales',async()=>{
  const {token}=await issue(a,first);
  for (const pages of [null,'texto',[false],['x'.repeat(60001)],Array(501).fill('hola'),Array(17).fill('x'.repeat(60000))]) {
    await call(a,'cases/'+first.id+'/documents',form(metadata(),pages),[400,413]);
  }
  const malformed=form({token});
  malformed.append('pages','[texto');
  await call(null,'scans/upload',malformed,400);
  assert.deepEqual(await files(first),[]);
  assert.equal(app.services.storage.objects.size,0);
  await call(null,'scans/upload',form({token},['Vigente']),201);
  assert.equal((await search(a,'vigente')).total,1);
});

test('una reasignación durante la carga del QR no deja contenido ni índices huérfanos',async()=>{
  const {token}=await issue(a,first);
  const {storage}=app.services;
  const put=storage.put;
  storage.put=async (...args)=>{
    await put(...args);
    await assign(first,app.profiles.asesorb.id);
  };
  try {
    await call(null,'scans/upload',form({token},['Constancia inconclusa']),410);
  } finally { storage.put=put; }
  assert.equal((await search(coord,'inconclusa')).total,0);
  assert.equal((await pending(notary)).total,0);
  assert.deepEqual((await app.db.query('select document_id from causas.document_pages')).rows,[]);
  assert.equal(storage.objects.size,0);
});

test('si se reasigna la causa durante la descarga se descartan los bytes antes de responder',async()=>{
  await upload(coord,first,['Copia de partida']);
  const {id}=(await search(a,'partida')).results[0];
  const storage=app.services.storage;
  const read=storage.get;
  storage.get=async (...args)=>{
    const bytes=await read(...args);
    await assign(first,app.profiles.asesorb.id);
    return bytes;
  };
  try { await call(a,'documents/'+id+'/download',undefined,404); }
  finally { storage.get=read; }
  const audit=await app.db.query("select id from causas.document_events where action='download'");
  assert.equal(audit.rows.length,0);
});

test('en una página larga devuelve el contexto de la palabra y omite el resto del texto',async()=>{
  const passage='Cabecera privada '+'notas de archivo '.repeat(2800)+'constancia registral final';
  await upload(coord,first,[passage]);
  const hit=(await search(a,'registral')).results[0];
  assert.match(hit.snippet,/registral/i);
  assert.ok(hit.snippet.length<=220);
  assert.doesNotMatch(JSON.stringify(hit),/Cabecera privada/);
  await upload(coord,first,undefined,'Fichero pendiente');
  const [doc]=(await pending(notary)).documents;
  await index(coord,doc.id,[passage]);
  assert.equal((await search(a,'registral')).total,2);
});

test('las páginas de resultados y pendientes son estables y se cuentan tras aplicar los permisos',async()=>{
  for (let i=0;i<23;i++) {
    await upload(a,first,i<12?undefined:['Inventario','Inventario'],'Inventario '+i);
  }
  await upload(coord,first,undefined,'Inventario adicional',true);
  const left=await search(a,'inventario');
  const right=await search(a,'inventario',20);
  assert.equal(left.total,23);
  assert.equal(left.pending,12);
  assert.equal(left.results.length,20);
  assert.equal(right.results.length,3);
  assert.deepEqual(await search(a,'inventario',0),left);
  assert.equal(new Set([...left.results,...right.results].map(d=>d.id)).size,23);
  assert.deepEqual((await search(a,'inventario',40)).results,[]);
  const firstBatch=await pending(coord);
  const lastBatch=await pending(coord,10);
  assert.equal(firstBatch.total,13);
  assert.equal(firstBatch.documents.length,10);
  assert.equal(lastBatch.documents.length,3);
  assert.equal(new Set([...firstBatch.documents,...lastBatch.documents].map(d=>d.id)).size,13);
});
