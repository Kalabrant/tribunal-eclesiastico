// Rutas binarias del expediente. Las rutas de Storage solo se construyen aquí,
// nunca a partir del nombre del fichero ni de datos de la causa.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const limit = 10*1024*1024;
const textLimit = 4*1024*1024;
const formats = {
  pdf:'application/pdf', jpg:'image/jpeg', png:'image/png', webp:'image/webp',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const sections = ['inicio','partes','pruebas','actuaciones','sentencia','comunicaciones','otros'];
const validCode = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
const keys = (value,fields) => Object.keys(value).length===fields.length && fields.every(k=>Object.hasOwn(value,k));

function validPages(pages) {
  if (!Array.isArray(pages) || !pages.length || pages.length>500) return false;
  let length = 0;
  return pages.every(page => typeof page==='string' && page.length<=60000 &&
    (length+=page.length)<=1000000 && !/[\u0000\p{Cs}]/u.test(page));
}

async function boundedBody(request,max) {
  if (!request.body) return {error:'invalid'};
  if (Number(request.headers.get('content-length'))>max) return {error:'large'};
  // Acotar también peticiones sin Content-Length, antes de analizar el formulario.
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size+=value.length;
      if (size>max) {
        await reader.cancel();
        return {error:'large'};
      }
      chunks.push(value);
    }
    return {blob:new Blob(chunks)};
  } catch {
    return {error:'invalid'};
  }
}

async function parseUpload(request,fields) {
  const type = request.headers.get('content-type') || '';
  if (!/^multipart\/form-data;/i.test(type)) return {error:'invalid'};
  const input = await boundedBody(request,limit+textLimit+65536);
  if (input.error) return input;
  try {
    const form = await new Response(input.blob,{headers:{'Content-Type':type}}).formData();
    if (form.has('pages')) fields.push('pages');
    const data = Object.fromEntries(form);
    if (!keys(data,fields) || [...form.keys()].length!==fields.length ||
      !(data.file instanceof Blob) || !data.file.size) return {error:'invalid'};
    if (data.file.size>limit) return {error:'large'};
    if (form.has('pages')) {
      if (typeof data.pages!=='string' || data.pages.length>textLimit) return {error:'invalid'};
      data.pages=JSON.parse(data.pages);
      if (!validPages(data.pages)) return {error:'invalid'};
    }
    return data;
  } catch {
    return {error:'invalid'};
  }
}

// Comprobar el directorio central de Office sin descomprimir contenido.
function office(bytes,main) {
  if (bytes.length<22 || bytes[0]!==80 || bytes[1]!==75 || bytes[2]!==3 || bytes[3]!==4) return false;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32 = i => view.getUint32(i,true), u16 = i => view.getUint16(i,true);
  let end = bytes.length-22;
  while (end>=Math.max(0,bytes.length-65557) && u32(end)!==0x06054b50) end--;
  if (end<0 || u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length) return false;
  let p = u32(end+16), types = false, content = false;
  const decode = new TextDecoder();
  for (let i=0;i<u16(end+10);i++) {
    if (p+46>end || u32(p)!==0x02014b50 || (u16(p+8)&1)) return false;
    const length = u16(p+28);
    const name = decode.decode(bytes.subarray(p+46,p+46+length));
    if (/vbaproject\.bin$/i.test(name)) return false;
    if (name==='[Content_Types].xml') types=true;
    if (name===main) content=true;
    p+=46+length+u16(p+30)+u16(p+32);
  }
  return p===end && types && content;
}

function matches(bytes,ext,scan) {
  const starts = (...signature) => signature.every((n,i)=>bytes[i]===n);
  if (ext==='pdf') {
    const pdf = new TextDecoder('latin1').decode(bytes);
    if (!/^%PDF-(1\.[0-7]|2\.0)/.test(pdf) || !/startxref\s+\d+\s+%%EOF\s*$/.test(pdf.slice(-2048)) ||
        !/\/(?:Type\s*\/Pages?|ObjStm)\b/.test(pdf) || /\/(JavaScript|JS|Launch|EmbeddedFile)\b/.test(pdf)) return false;
    if (scan) {
      const pages = pdf.match(/\/Type\s*\/Page\b/g)?.length || 0;
      if (pages<1 || pages>20 || !/\/Type\s*\/Catalog\b/.test(pdf)) return false;
    }
    return true;
  }
  if (ext==='jpg') return starts(255,216,255) && bytes.length>10 && bytes.at(-2)===255 && bytes.at(-1)===217;
  if (ext==='png') return starts(137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82) && bytes.length>45;
  if (ext==='webp') return starts(82,73,70,70) && new TextDecoder().decode(bytes.subarray(8,15))==='WEBPVP8';
  if (ext==='docx' || ext==='xlsx') return office(bytes,ext==='docx'?'word/document.xml':'xl/workbook.xml');
  return false;
}

export async function documentsRequest({request,route,body,session,rpc,storage,fail,json,result,headers,digest,validText}) {
  const call = (op,data,method='tribunal_expedientes') => rpc(method,{
    op,data,actor:session?.id || null,session_key:session?.sessionId || null
  });
  const search = (op,data) => call(op,data,'tribunal_busqueda');
  const metadata = data => validText(data.title,1,120) && sections.includes(data.category) && typeof data.reserved==='boolean';
  const folder = route.match(/^(GET|POST) \/api\/cases\/([^/]+)\/(documents|scans)$/);
  const doc = route.match(/^(GET|POST) \/api\/documents\/([^/]+)\/(download|edit)$/);
  const cancel = route.match(/^POST \/api\/scans\/([^/]+)\/cancel$/);
  const scan = route==='POST /api/scans/upload';
  if (route==='POST /api/scans/check') {
    if (!keys(body,['token']) || !validCode(body.token)) return fail('expired');
    return result(await call('check_scan',{digest:await digest(body.token)}));
  }
  if (!scan && !session) return fail('auth');
  // Las consultas viajan en el cuerpo de POST. No se admiten filtros de
  // autorización del cliente ni se envían términos en la URL.
  if (route==='POST /api/documents/search' || route==='POST /api/documents/pending') {
    const op = route.endsWith('/search') ? 'search' : 'pending';
    const offset = Object.hasOwn(body,'offset') ? body.offset : 0;
    const fields = op==='search' ? ['query'] : [];
    if (Object.hasOwn(body,'offset')) fields.push('offset');
    if (!keys(body,fields) || !Number.isSafeInteger(offset) || offset<0 || offset>1000000) return fail('invalid');
    if (op==='pending') return result(await search(op,{offset}));
    if (!validText(body.query,2,100) || !/[\p{L}\p{N}]/u.test(body.query)) return fail('invalid');
    return result(await search(op,{query:body.query.trim().normalize('NFC'),offset}));
  }
  const index = route.match(/^POST \/api\/documents\/([^/]+)\/index$/);
  if (index && uuid.test(index[1])) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) return fail('invalid');
    const input=await boundedBody(request,textLimit);
    if (input.error) return fail('invalid');
    let data;
    try { data=JSON.parse(await input.blob.text()); } catch { return fail('invalid'); }
    if (!data || !keys(data,['pages']) || !validPages(data.pages)) return fail('invalid');
    return result(await search('index',{id:index[1],pages:data.pages}));
  }
  if (cancel && uuid.test(cancel[1])) {
    if (!keys(body,[])) return fail('invalid');
    return result(await call('cancel',{id:cancel[1]}));
  }
  if (doc && uuid.test(doc[2])) {
    const id = doc[2];
    if (doc[1]==='POST' && doc[3]==='edit') {
      if (!keys(body,['title','category','reserved','revision']) || !metadata(body) ||
          !Number.isSafeInteger(body.revision) || body.revision<1) return fail('invalid');
      return result(await call('edit',{...body,id}));
    }
    if (doc[1]!=='GET' || doc[3]!=='download') return fail('missing');
    const info = await search('prepare_download',{id});
    if (info.error) return fail(info.error);
    const bytes = await storage.get(info.id+'.'+info.extension);
    if (bytes.length!==info.size) return fail('unavailable');
    const confirmed = await call('download',{id});
    if (confirmed.error) return fail(confirmed.error);
    return new Response(bytes,{headers:{...headers,'Content-Type':formats[info.extension],
      'Content-Disposition':'attachment; filename="documento.'+info.extension+'"',
      'Content-Security-Policy':"default-src 'none'; sandbox"}});
  }
  const caseId = folder?.[2];
  if (!scan) {
    if (!caseId || !uuid.test(caseId)) return fail('missing');
    if (folder[3]==='scans') {
      if (folder[1]!=='POST' || !keys(body,['title','category','reserved']) || !metadata(body)) return fail('invalid');
      const token = newCode();
      const ticket = await call('issue',{...body,caseId,digest:await digest(token)});
      return ticket.error ? fail(ticket.error) : json({...ticket,token},201);
    }
    if (folder[1]==='GET') return result(await call('list',{caseId}));
  }

  const form = await parseUpload(request,scan?['file','token']:['file','title','category','reserved']);
  if (form.error) return fail(form.error);
  const {file} = form;
  const ext = file.name?.toLowerCase().match(/\.([a-z]+)$/)?.[1];
  const extension = ext==='jpeg' ? 'jpg' : ext;
  if (!Object.hasOwn(formats,extension) || (scan && extension!=='pdf')) return fail('file');
  const data = {uploadId:crypto.randomUUID(),extension,size:file.size};
  if (scan) {
    if (!validCode(form.token)) return fail('expired');
    data.digest = await digest(form.token);
  } else {
    if (!['true','false'].includes(form.reserved)) return fail('invalid');
    Object.assign(data,{caseId,title:form.title,category:form.category,reserved:form.reserved==='true'});
    if (!metadata(data)) return fail('invalid');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!matches(bytes,extension,scan)) return fail('file');
  const permitted = await call(scan?'claim_scan':'prepare',data);
  if (permitted.error) return fail(permitted.error);
  if (!scan) data.revision = permitted.revision;
  const path = data.uploadId+'.'+extension;
  try {
    await storage.put(path,bytes,formats[extension]);
  } catch {
    if (scan) await call('release_scan',data);
    return fail('unavailable');
  }
  // Volver a comprobar la asignación, la sesión y la reserva tras transferir.
  // Si el resultado de la transacción es incierto, nunca borrar un objeto
  // que podría estar asociado ya a un documento confirmado.
  if (form.pages) data.pages = form.pages;
  const saved = await search(scan?'save_scan':'save',data);
  if (saved.error) {
    await storage.remove(path);
    if (scan) await call('release_scan',data);
    return fail(saved.error);
  }
  return result(saved,201);
}
