import { documentsRequest } from './documents.mjs';

// La API no acepta un usuario, perfil ni sesión declarados en la solicitud.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const stages = ['recibida','citaciones','instruccion','peritaje','estudio','firmada','notificacion','archivada'];
const encoder = new TextEncoder();
const year = new Intl.DateTimeFormat('es-VE',{year:'numeric', timeZone:'America/Caracas'});
const messages = {
  file:[400,'El archivo no corresponde al formato indicado o no es compatible. Revíselo y vuelva a intentarlo.'],
  large:[413,'Cada documento puede ocupar hasta 10 MB.'],
  expired:[410,'Este código ya no está disponible. Solicite otro en el expediente.'],
  invalid:[400,'Revise los campos e intente de nuevo.'],
  auth:[401,'Compruebe su correo y contraseña.'],
  forbidden:[403,'Su cuenta no tiene acceso a esta operación.'],
  activation:[400,'Compruebe el correo y el código de activación. Si venció, solicite uno nuevo a coordinación.'],
  existing:[409,'No se pudo completar el alta. Pida a coordinación que verifique la cuenta.'],
  missing:[404,'No se encontró el registro. Actualice la lista.'],
  duplicate:[409,'Ya existe un registro con ese correo o protocolo.'],
  early:[409,'Espere hasta la hora de la entrevista para abrir la causa.'],
  stale:[409,'El registro ha cambiado. Actualice la lista antes de continuar.'],
  rate:[429,'Se hicieron varios intentos. Espere unos minutos antes de volver a probar.'],
  unavailable:[503,'No se pudo conectar con el sistema de causas. Intente de nuevo.']
};
const validText = (value,min,max) => typeof value === 'string' && value.trim().length >= min &&
  value.length <= max && !/[\p{Cc}\p{Cs}<>]/u.test(value);
const idOrNull = id => id === null || (typeof id === 'string' && uuid.test(id));
const isId = value => typeof value==='string' && uuid.test(value);
const fumusLimits = {
  referredBy:140, name:100, birthDate:10, identity:30, profession:100, phone:24,
  email:254, address:350, spouse:150, parish:150, diocese:150, marriageDate:10,
  children:2, civil:2, notes:1000
};
function cleanFumus(fields) {
  if (!fields || typeof fields.approximate!=='boolean' ||
      Object.keys(fields).length!==Object.keys(fumusLimits).length+1) return null;
  const clean={approximate:fields.approximate};
  for (const [key,max] of Object.entries(fumusLimits)) {
    let value=fields[key];
    if (typeof value!=='string') return null;
    value=value.trim().normalize('NFC').replace(/\r\n?/g,'\n');
    const text=key==='notes' || key==='address' ? value.replace(/\n/g,' ') : value;
    if (!validText(text,0,max)) return null;
    clean[key]=value;
  }
  const {name,phone,email,children,civil,marriageDate,birthDate,approximate}=clean;
  if (name.length<2 || !/^\+?[\d ()-]+$/.test(phone) || phone.replace(/\D/g,'').length<7 ||
      (email && !validMail(email)) || !['','si','no'].includes(civil) ||
      (children && !/^\d{1,2}$/.test(children)) || (birthDate && !validDate(birthDate))) return null;
  if (marriageDate && !validDate(marriageDate) &&
      !(approximate && /^\d{4}$/.test(marriageDate) && marriageDate>='1900')) return null;
  return clean;
}
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || value<'1900-01-01') return false;
  const day = new Date(value+'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0,10) === value;
}
const validMail = mail => validText(mail,5,254) && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(mail);
const normalize = email => email.trim().toLowerCase();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes,b=>alphabet[b%32]).join('');
}
async function digest(code) {
  const data = await crypto.subtle.digest('SHA-256',encoder.encode(code));
  return Array.from(new Uint8Array(data),b=>b.toString(16).padStart(2,'0')).join('');
}

export function createHandler({ origins, rpc, auth, storage }) {
  return async request => {
    const origin = request.headers.get('origin');
    const headers = {
      'Vary':'Origin','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
      'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':'authorization, apikey, content-type'
    };
    const json = (body,status=200) => Response.json(body,{status,headers});
    function fail(code) {
      const [status,error] = messages[code] || messages.unavailable;
      return json({error},status);
    }
    const result = (value,status) => value.error ? fail(value.error) : json(value,status);
    if (origin && !origins.includes(origin)) return fail('forbidden');
    if (origin) headers['Access-Control-Allow-Origin'] = origin;
    if (request.method==='OPTIONS') return new Response(null,{status:204,headers});
    const url = new URL(request.url);
    const route = request.method+' '+url.pathname.replace(/^\/(?:functions\/v1\/)?causas(?=\/api\/)/,'');
    if (url.search) return fail('invalid');
    let body = {};
    // Los archivos y la transcripción del índice se leen con sus propios
    // límites en documentsRequest. El QR viaja en el formulario de escaneo.
    const streamed = route==='POST /api/scans/upload' || /^POST \/api\/(cases\/[^/]+\/documents|documents\/[^/]+\/index)$/.test(route);
    if (request.method==='POST' && !streamed) {
      try {
        const maxBody=route==='POST /api/fumus/save' ? 16384 : 4096;
        if (Number(request.headers.get('content-length'))>maxBody) return fail('invalid');
        const bytes = await request.arrayBuffer();
        if (bytes.byteLength>maxBody || (bytes.byteLength && !request.headers.get('content-type')?.startsWith('application/json'))) return fail('invalid');
        if (bytes.byteLength) body = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        if (!body || typeof body!=='object' || Array.isArray(body)) return fail('invalid');
      } catch { return fail('invalid'); }
    }
    const only = (...keys) => Object.keys(body).every(key=>keys.includes(key));
    let session;
    const call = (op,data={}) => rpc('tribunal_causas',{
      op,data,actor:session?.id || null,session_key:session?.sessionId || null
    });

    try {
      const documentRoute = () => documentsRequest({request,route,body,session,rpc,storage,
        fail,json,result,headers,digest,validText});
      if (route==='POST /api/scans/upload' || route==='POST /api/scans/check') return await documentRoute();
      if (route==='POST /api/login') {
        if (!only('email','password') || !validMail(body.email) || typeof body.password!=='string' || !body.password) return fail('auth');
        session = await auth.login(normalize(body.email),body.password);
        if (session?.limited) return fail('rate');
        if (!session?.id || !session.token || !session.sessionId) return fail('auth');
        const {profile} = await call('me');
        if (!profile) {
          await auth.logout(session.token);
          return fail('forbidden');
        }
        return json({profile,token:session.token,expiresAt:session.expiresAt});
      }

      if (route==='POST /api/activate') {
        if (!only('email','code','password') || !validMail(body.email) || typeof body.code!=='string') return fail('activation');
        const {password} = body;
        if (typeof password!=='string' || Array.from(password.trim()).length<12 || encoder.encode(password).length>72) {
          return json({error:'Utilice al menos 12 caracteres y un máximo de 72 bytes.'},400);
        }
        const email = normalize(body.email);
        const code = body.code.toUpperCase().replace(/[\s-]/g,'');
        if (!/^[A-HJ-NP-Z2-9]{20}$/.test(code)) return fail('activation');
        const ticket = crypto.randomUUID();
        const claim = await call('claim',{email,ticket,digest:await digest(code)});
        if (!claim.id) return fail('activation');
        // El alta nunca cambia la clave de un usuario que ya exista.
        const account = await auth.create(email,password);
        if (!account?.id) {
          await call('release',{id:claim.id,ticket});
          return fail('existing');
        }
        return result(await call('bind',{id:claim.id,ticket,uid:account.id}));
      }

      const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
      if (!token || !(session=await auth.user(token))?.id || !session.sessionId) return fail('auth');
      // La sesión de Agenda identifica al usuario. Solo su perfil interno
      // vigente le da acceso al contenido de una ficha.
      if (route==='POST /api/fumus/access') {
        if (!only()) return fail('invalid');
        const {profile}=await call('me');
        return json({allowed:['notaria','coordinador'].includes(profile?.role)});
      }
      const fumus=route.match(/^POST \/api\/fumus\/(list|detail|save|print|open|advisors|linked)$/);
      if (fumus) {
        const op=fumus[1];
        const send=(data,status=200)=>rpc('tribunal_fumus',{
          op,data,actor:session.id,session_key:session.sessionId
        }).then(value=>result(value,status));
        if (op==='advisors') return only() ? await send({}) : fail('invalid');
        if (op==='list') {
          const {query='',offset=0}=body;
          if (!only('query','offset') || !validText(query,0,100) || !Number.isSafeInteger(offset) ||
              offset<0 || offset>1000000) return fail('invalid');
          return await send({query:query.trim(),offset});
        }
        const {id,caseId,revision}=body;
        if (op==='linked') return isId(caseId) && only('caseId') ? await send({caseId}) : fail('invalid');
        if (op==='detail') {
          if (isId(id) && only('id')) return await send({id});
          if (isId(caseId) && only('caseId')) return await send({caseId});
          return fail('invalid');
        }
        if (!isId(id) || !Number.isSafeInteger(revision) || revision<0 || revision>2147483647) return fail('invalid');
        if (op==='save') {
          const fields=cleanFumus(body.fields);
          if (!only('id','revision','fields') || !fields) return fail('invalid');
          return await send({id,revision,fields});
        }
        if (op==='print') return only('id','revision') ? await send({id,revision}) : fail('invalid');
        const {protocol,title,year:started,advisorId}=body;
        if (!only('id','revision','protocol','title','year','advisorId') || !validText(protocol,2,40) ||
            !validText(title,2,150) || !Number.isInteger(started) || started<1900 ||
            started>Number(year.format(new Date())) || !idOrNull(advisorId)) return fail('invalid');
        return await send({id,revision,protocol,title,year:started,advisorId},201);
      }
      if (/\/api\/(cases\/[^/]+\/)?(documents|scans)(\/|$)/.test(route)) return await documentRoute();
      if (route==='POST /api/logout') {
        await auth.logout(token);
        return json({ok:true});
      }
      const board = (op,data={}) => rpc('tribunal_tablero',{
        op,data,actor:session.id,session_key:session.sessionId
      });
      if (route==='GET /api/monitor') return result(await board('monitor'));
      const deadline = route.match(/^POST \/api\/cases\/([^/]+)\/deadlines$/);
      if (deadline && uuid.test(deadline[1])) {
        const {title,dueDate} = body;
        if (!only('title','dueDate') || !validText(title,1,200) || !validDate(dueDate)) return fail('invalid');
        return result(await board('add_deadline',{id:deadline[1],title:title.trim(),dueDate}),201);
      }
      const complete = route.match(/^POST \/api\/deadlines\/([^/]+)\/complete$/);
      if (complete && uuid.test(complete[1])) {
        if (!only()) return fail('invalid');
        return result(await board('complete',{id:complete[1]}));
      }
      const track = (op,data) => rpc('tribunal_seguimiento',{
        op,data,actor:session.id,session_key:session.sessionId
      });
      const progress = route.match(/^(GET|POST) \/api\/cases\/([^/]+)\/progress$/);
      if (progress && uuid.test(progress[2])) {
        const id = progress[2];
        if (progress[1]==='GET') return result(await track('progress',{id}));
        const {date,summary,nextStep=null,dueDate=null} = body;
        if (!only('date','summary','nextStep','dueDate') || !validDate(date) || typeof summary!=='string'
          || !validText(summary.replace(/\r?\n/g,' '),3,800) || summary.length>800
          || (nextStep!==null && !validText(nextStep,1,200))
          || (dueDate!==null && (!validDate(dueDate) || dueDate<date || !nextStep))) return fail('invalid');
        return result(await track('record',{id,date,summary:summary.trim(),nextStep:nextStep?.trim()||null,dueDate}),201);
      }
      const review = route.match(/^POST \/api\/progress\/([^/]+)\/review$/);
      if (review && uuid.test(review[1])) {
        if (!only()) return fail('invalid');
        return result(await track('review',{id:review[1]}));
      }
      const report = route.match(/^GET \/api\/reports\/([^/]+)(?:\/([^/]+))?$/);
      if (report) {
        const [,month,advisorId=null] = report;
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month<'1900-01' || !idOrNull(advisorId)) return fail('invalid');
        return result(await track('report',{month,advisorId}));
      }
      if (route==='GET /api/me') return result(await call('me'));
      if (route==='GET /api/cases') return result(await call('list'));
      if (route==='POST /api/cases') {
        const {protocol,title,year:started,stage,advisorId} = body;
        if (!only('protocol','title','year','stage','advisorId') || !validText(protocol,2,40) || !validText(title,2,150)
          || !Number.isInteger(started) || started<1900 || started>Number(year.format(new Date()))
          || !stages.includes(stage) || !idOrNull(advisorId)) return fail('invalid');
        return result(await call('create',{protocol,title,year:started,stage,advisorId}),201);
      }
      if (route==='POST /api/advisors') {
        if (!only('email','name') || !validMail(body.email) || !validText(body.name,2,100)) return fail('invalid');
        return result(await call('add_advisor',{email:normalize(body.email),name:body.name.trim()}),201);
      }
      const detail = route.match(/^GET \/api\/cases\/([^/]+)$/);
      if (detail && uuid.test(detail[1])) return result(await call('detail',{id:detail[1]}));

      const edit = route.match(/^POST \/api\/cases\/([^/]+)\/(assign|stage)$/);
      if (edit && uuid.test(edit[1])) {
        const [,id,op] = edit;
        const {revision,reason,advisorId,stage} = body;
        const assign = op==='assign';
        if (!only('reason','revision',assign?'advisorId':'stage') || !Number.isSafeInteger(revision) || revision<1 ||
          !validText(reason,3,200) || (assign ? !idOrNull(advisorId) : !stages.includes(stage))) return fail('invalid');
        return result(await call(op,{id,revision,reason,...(assign?{advisorId}:{stage})}));
      }
      const account = route.match(/^POST \/api\/advisors\/([^/]+)\/(issue|access)$/);
      if (account && uuid.test(account[1])) {
        const [,id,op] = account;
        if (op==='access') {
          if (!only('active') || typeof body.active!=='boolean') return fail('invalid');
          return result(await call(op,{id,active:body.active}));
        }
        if (!only()) return fail('invalid');
        const code = makeCode();
        const issued = await call('issue',{id,digest:await digest(code)});
        if (!issued.ok) return fail(issued.error);
        return json({code:code.match(/.{4}/g).join('-')});
      }
      return fail('missing');
    } catch {
      // No registrar cuerpos, tokens, códigos ni datos del expediente.
      return fail('unavailable');
    }
  };
}
