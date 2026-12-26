// La lógica HTTP se comparte entre la Edge Function y las pruebas locales.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const hours = ['08:00','08:30','09:00','09:30','10:00','10:30','11:00','11:30','12:00'];
const errors = {
  forbidden: [401, 'Acceso no autorizado. Compruebe sus credenciales.'],
  invalid: [400, 'Revise los datos de la solicitud.'],
  schedule: [400, 'Elija un turno futuro de 30 minutos, de martes a jueves entre las 8:00 y el mediodía.'],
  taken: [409, 'El turno ya no está disponible. Consulte los horarios actualizados.'],
  overlap: [409, 'Ya existe un turno en ese intervalo. Elija otro horario.'],
  stale: [409, 'Otra persona modificó esta solicitud. Actualice la agenda.'],
  past: [409, 'La hora de la cita ya pasó. Actualice la agenda.'],
  rate: [429, 'Se han recibido varias solicitudes. Espere e intente más tarde.'],
  unavailable: [503, 'No se pudo acceder a la agenda. Intente de nuevo más tarde.']
};

const interviewChoices = {
  callback: ['temprano','tarde'],
  topic: ['orientacion','documentos','seguimiento','otra'],
  marriage: ['catolico','civil','otro'],
  place: ['maracaibo','venezuela','exterior'],
  civil: ['separacion','tramite','divorcio','otra']
};
const localYear = new Intl.DateTimeFormat('es-VE',{ year:'numeric', timeZone:'America/Caracas' });

// No aceptar campos libres adicionales ni copiar el cuerpo completo de la solicitud.
function interviewAnswers(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const answers = {};
  for (const [key,value] of Object.entries(input)) {
    if (typeof value !== 'string') return null;
    if (key === 'email') {
      if (value.length > 254 || !/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(value) || /[\p{Cc}]/u.test(value)) return null;
    } else if (key === 'year') {
      if (!/^\d{4}$/.test(value) || +value < 1900 || +value > Number(localYear.format(new Date()))) return null;
    } else if (!Object.hasOwn(interviewChoices,key) || !interviewChoices[key].includes(value)) return null;
    answers[key] = value;
  }
  return answers;
}

function booking(input, whatsapp) {
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
  const phone = typeof input.phone === 'string' ? input.phone : '';
  if (typeof input.requestId !== 'string' || typeof input.slotId !== 'string'
      || !uuid.test(input.requestId) || !uuid.test(input.slotId)
      || name.length < 2 || name.length > 100 || !/\p{L}/u.test(name) || /[\p{Cc}<>]/u.test(name)
      || !/^\+[1-9]\d{7,14}$/.test(phone) || (phone.startsWith('+58') && !/^\+58[1-9]\d{9}$/.test(phone))
      || typeof input.consent !== 'boolean') return null;
  return { requestId: input.requestId, slotId: input.slotId, name, phone, consent: whatsapp && input.consent };
}

// Un aviso se toma una vez. Los rechazos transitorios se reprograman en la base de datos.
export async function dispatch({ rpc, notify }, { ticket = null, immediate_id = null }) {
  const batch = await rpc('tribunal_claim', { ticket, immediate_id });
  if (batch.error) return batch;
  await Promise.all(batch.jobs.map(async job => {
    let result;
    try {
      result = await notify(job);
    } catch {
      // Si la conexión se cortó, se desconoce si Meta lo recibió. Evitar duplicados.
      result = { outcome: 'failed' };
    }
    await rpc('tribunal_finish', {
      notice_id: job.id, outcome: result.outcome, provider: result.provider ?? null
    });
  }));
  return { processed: batch.jobs.length };
}

export function createHandler(services) {
  const { origins, rpc, auth, notify, demo = false } = services;
  const whatsapp = Boolean(notify);
  return async request => {
    const origin = request.headers.get('origin');
    const headers = {
      'Vary': 'Origin', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    };
    const json = (body, status = 200) => Response.json(body, { status, headers });
    function fail(code) {
      const [status, error] = errors[code] || errors.unavailable;
      return json({ error }, status);
    }
    if (origin && !origins.includes(origin)) return json({ error: 'Origen no permitido.' }, 403);
    if (origin) headers['Access-Control-Allow-Origin'] = origin;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

    const path = new URL(request.url).pathname.replace(/^\/(?:functions\/v1\/)?agenda(?=\/api\/)/, '');
    const route = request.method + ' ' + path;
    let input = {};
    if (request.method === 'POST') {
      if (!request.headers.get('content-type')?.startsWith('application/json')) return fail('invalid');
      try {
        if (Number(request.headers.get('content-length')) > 4096) return fail('invalid');
        const text = await request.text();
        if (text.length > 4096) return fail('invalid');
        input = JSON.parse(text);
        if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('invalid');
      } catch { return fail('invalid'); }
    }
    let session;
    const call = (op, data = {}) => rpc('tribunal_agenda', {
      op, data, actor: session?.id ?? null, session_key: session?.sessionId ?? null
    });
    const respond = async (result, status = 200) => {
      if (result.error) return fail(result.error);
      const { outgoing, scheduled = true, ...payload } = result;
      // Una avería al notificar nunca convierte una reserva guardada en un error de reserva.
      if (outgoing && whatsapp) {
        const job = dispatch(services, { immediate_id: outgoing }).catch(() => {
          console.warn('Aviso pendiente de revisión en la agenda.');
        });
        if (services.waitUntil) services.waitUntil(job);
        else await job;
      }
      return json({ ...payload, whatsapp: whatsapp && scheduled, demo }, status);
    };
    try {
      if (route === 'GET /api/slots') return respond(await call('available'));
      if (route === 'POST /api/requests') {
        const data = booking(input, whatsapp);
        if (!data) return json({ error: 'Revise el nombre, el teléfono y el turno seleccionado.' }, 400);
        data.interview = interviewAnswers(input.interview);
        if (!data.interview) return json({ error: 'Revise los datos opcionales de la entrevista. Puede dejar en blanco lo que prefiera conversar en persona.' }, 400);
        return respond(await call('book', data), 201);
      }
      if (route === 'POST /api/dispatch') {
        if (origin || !uuid.test(input.ticket)) return fail('forbidden');
        if (!whatsapp) return json({ processed: 0 });
        const result = await dispatch(services, { ticket: input.ticket });
        return result.error ? fail(result.error) : json(result);
      }
      if (route === 'POST /api/admin/login') {
        if (typeof input.email !== 'string' || typeof input.password !== 'string') return fail('forbidden');
        session = await auth.login(input.email.trim(), input.password);
        if (session?.limited) return fail('rate');
        if (!session?.id || !session.token) return fail('forbidden');
        const permission = await call('authorized');
        if (!permission.allowed) {
          await auth.logout(session.token);
          return fail('forbidden');
        }
        return json({ token: session.token, expiresAt: session.expiresAt });
      }
      if (!path.startsWith('/api/admin/')) return json({ error: 'Ruta no encontrada.' }, 404);
      const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
      if (!token || !(session = await auth.user(token))?.id) return fail('forbidden');
      if (route === 'POST /api/admin/logout') {
        await auth.logout(token);
        return json({ ok: true });
      }
      if (route === 'GET /api/admin/schedule') return respond(await call('schedule'));
      if (route === 'POST /api/admin/slots') {
        const { date, start, end } = input;
        const index = hours.indexOf(start);
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
            || date < '2027-01-05' || ![2,3,4].includes(new Date(date + 'T12:00:00Z').getUTCDay())
            || index < 0 || index >= hours.length - 1 || hours[index+1] !== end) return fail('schedule');
        const result = await call('create', { date, start, end });
        return result.error === 'invalid' ? fail('schedule') : respond(result, 201);
      }
      const id = path.slice(path.lastIndexOf('/') + 1);
      if (!uuid.test(id)) return fail('invalid');
      if (route === 'DELETE /api/admin/slots/' + id) return respond(await call('remove', { id }));
      if (route === 'POST /api/admin/requests/' + id && ['confirm','reject','cancel'].includes(input.action)) {
        return respond(await call(input.action, { id }));
      }
      return fail('invalid');
    } catch {
      // No incluir teléfonos, credenciales ni respuestas de terceros en los registros.
      return fail('unavailable');
    }
  };
}
