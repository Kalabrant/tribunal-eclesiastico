(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const login = byId('login');
  const filters = { search: byId('search'), date: byId('date-filter') };
  const slotDialog = byId('slot-dialog');
  const slotForm = byId('slot-form');
  const review = byId('review-dialog');
  const list = byId('agenda');
  const zone = 'America/Caracas';
  const dayFormat = new Intl.DateTimeFormat('es-VE', {
    timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  });
  const noticeFormat = new Intl.DateTimeFormat('es-VE', {
    timeZone: zone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false
  });
  const statusText = {
    available: 'Disponible', pending: 'Por confirmar', confirmed: 'Confirmada',
    cancelled: 'Cancelada', rejected: 'Rechazada', closed: 'Sin publicar'
  };
  const actionText = {
    confirm: ['Confirmar', 'Confirmar entrevista', 'La cita quedará confirmada para este horario.', 'Entrevista confirmada.'],
    reject: ['Rechazar', 'Rechazar solicitud', 'La solicitud se rechazará y el turno volverá a estar disponible.', 'Solicitud rechazada.'],
    cancel: ['Cancelar cita', 'Cancelar cita', 'La cita se cancelará y el turno volverá a estar disponible.', 'Cita cancelada.'],
    reopen: ['Publicar turno', 'Publicar turno', 'Este horario estará disponible para solicitar una cita en la web del Tribunal.', 'Turno publicado.'],
    delete: ['Retirar turno', 'Retirar turno', 'Este horario dejará de estar disponible para nuevas solicitudes.', 'Turno retirado.']
  };
  const noticeKinds = {
    pending: 'Solicitud', confirmed: 'Confirmación', reminder: 'Recordatorio',
    cancelled: 'Cancelación', rejected: 'Rechazo'
  };
  const noticeStates = {
    queued: 'Pendiente', sent: 'Aceptado por WhatsApp', failed: 'Error de envío',
    skipped: 'Omitido', sending: 'En curso', simulated: 'Simulado'
  };
  let schedule;
  let selected;
  let busy = false;
  let canOpenFumus = false;
  let refreshId = 0;
  let session = 0;
  let nextStart = Infinity;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function request(path, method, body) {
    const active = session;
    const options = { method };
    if (body) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await window.agendaFetch(path, options);
    const data = await response.json().catch(() => ({}));
    if (active !== session) throw Object.assign(new Error('Su sesión terminó.'),{status:401});
    if (!response.ok) {
      const error = new Error(data.error || 'No se pudo completar la operación.');
      error.status = response.status;
      throw error;
    }
    return data;
  }
  const api = (path, method = 'GET', body) => request('/api/admin/' + path, method, body);
  const fumusApi = (path, body) => {
    if (!path.startsWith('fumus/')) throw new Error('Ruta de entrevista no válida.');
    return request('/api/' + path, 'POST', body);
  };

  function clearReview() {
    selected = null;
    byId('review-slot').textContent = '';
    byId('review-detail').textContent = '';
  }

  function resetFilters() {
    filters.date.value = '';
    filters.search.value = '';
  }

  function showLogin(message = '') {
    session++;
    refreshId++;
    canOpenFumus = false;
    byId('fumus-help').hidden = true;
    fumus?.close();
    schedule = null;
    dates = [];
    nextStart = Infinity;
    date = month = undefined;
    view = 'day';
    byId('guide').close();
    byId('dates').replaceChildren();
    byId('pending-count').textContent = byId('view-title').textContent = '';
    togglePassword(false);
    slotDialog.close();
    review.close();
    clearReview();
    login.reset();
    resetFilters();
    byId('panel').hidden = byId('logout').hidden = byId('loading').hidden = true;
    list.replaceChildren();
    byId('feedback').textContent = byId('panel-error').textContent = byId('count').textContent = '';
    byId('access').hidden = false;
    byId('login-error').textContent = message;
  }

  // Bloquear un segundo envío mientras se comprueba la respuesta del primero.
  async function run(task, errorId = 'panel-error') {
    if (busy) return;
    busy = true;
    refreshId++;
    const forms = document.querySelectorAll('#login, #slot-form, #review-dialog, #panel');
    forms.forEach(form => form.setAttribute('aria-busy','true'));
    const controls = document.querySelectorAll('#login button[type="submit"], #slot-form button[type="submit"], #review-confirm, #refresh, #logout, #new-slot');
    controls.forEach(control => { control.disabled = true; });
    byId(errorId).textContent = byId('feedback').textContent = '';
    try {
      await task();
    } catch (error) {
      if (error.status === 401 && errorId !== 'login-error') {
        showLogin('Su sesión venció. Inicie sesión de nuevo.');
        return;
      }
      const output = byId(errorId);
      output.textContent = error.status ? error.message :
        'No se pudo conectar con la agenda. Compruebe la conexión y vuelva a intentarlo.';
      output.focus();
    } finally {
      busy = false;
      forms.forEach(form => form.removeAttribute('aria-busy'));
      controls.forEach(control => { control.disabled = false; });
    }
  }

  const dateLabel = day => dayFormat.format(new Date(day + 'T12:00:00Z'));
  const timeLabel = slot => slot.end === '12:00' ? '11:30 a. m. – 12 m.' :
    slot.start.replace(/^0/,'') + ' – ' + slot.end.replace(/^0/,'') + ' a. m.';
  const startsAt = slot => Date.parse(slot.date + 'T' + slot.start + ':00-04:00');
  const past = slot => startsAt(slot) <= Date.now();
  const archived = slot => past(slot) || slot.status === 'cancelled' || slot.status === 'rejected';

  // Ejemplos visibles solo en la demostración. En producción Meta usa sus plantillas aprobadas.
  function exampleMessage(kind, slot) {
    const when = slot.date.split('-').reverse().join('/') + ' a las ' + slot.start + ' a. m.';
    const place = 'en el Palacio Arzobispal de Maracaibo';
    const examples = {
      pending: 'Recibimos su solicitud para el ' + when + ' Está pendiente de confirmación. Espere nuestro aviso antes de acudir.',
      confirmed: 'Su cita del ' + when + ' ' + place + ' está confirmada.',
      reminder: 'Le recordamos su cita de mañana, ' + when + ' ' + place + '.',
      cancelled: 'Se canceló su cita del ' + when + ' Puede solicitar otro horario.',
      rejected: 'No pudimos confirmar su cita del ' + when + ' Puede solicitar otro horario.'
    };
    return examples[kind];
  }

  function notifications(slot) {
    const request = slot.request;
    if (!request.consent) return element('p', 'Sin avisos de WhatsApp. Contacte por teléfono.', 'notices');
    if (!request.notifications?.length) return element('p', 'WhatsApp autorizado · Sin avisos registrados', 'notices');
    const details = element('details', '', 'notices');
    const messages = element('ul');
    const failed = request.notifications.some(note => note.state === 'failed' ||
      (note.state === 'skipped' && ['rejected','cancelled'].includes(note.kind)));
    const summary = failed ? 'Revise los avisos · Contacte por teléfono' :
      schedule.demo ? 'WhatsApp · Ver mensajes de prueba' : 'WhatsApp autorizado · Ver avisos';
    details.append(element('summary', summary, failed ? 'failed' : ''), messages);
    for (const note of request.notifications) {
      let label = noticeKinds[note.kind] + ' · ' + noticeStates[note.state];
      if (note.state === 'queued' && note.dueAt) label += ' · ' + noticeFormat.format(Number(note.dueAt));
      const item = element('li', label, note.state === 'failed' ? 'failed' : '');
      if (schedule.demo && ['simulated','queued'].includes(note.state)) {
        item.append(element('p', exampleMessage(note.kind,slot), 'preview'));
      }
      messages.append(item);
    }
    return details;
  }

  const callbackTimes = { temprano:'De 8:00 a 10:00 a. m.', tarde:'De 10:00 a. m. a 12 del mediodía' };
  const interviewTopics = {
    orientacion:'Primera orientación sobre nulidad', documentos:'Preparación de documentos',
    seguimiento:'Seguimiento de una consulta anterior', otra:'Otra consulta'
  };
  const marriageTypes = { catolico:'Por la Iglesia católica', civil:'Solo civil', otro:'Otro' };
  const marriagePlaces = { maracaibo:'Arquidiócesis de Maracaibo', venezuela:'Otra diócesis de Venezuela', exterior:'Fuera de Venezuela' };
  const civilStatuses = { separacion:'Separación sin divorcio', tramite:'Divorcio en trámite', divorcio:'Divorcio finalizado', otra:'Otra situación' };

  function addInterview(row, answers = {}) {
    const data = element('dl');
    for (const [label, value] of [
      ['Motivo de consulta', interviewTopics[answers.topic]],
      ['Horario para llamar', callbackTimes[answers.callback]],
      ['Correo electrónico', answers.email],
      ['Tipo de matrimonio', marriageTypes[answers.marriage]],
      ['Año aproximado', answers.year],
      ['Lugar de celebración', marriagePlaces[answers.place]],
      ['Situación civil', civilStatuses[answers.civil]]
    ]) {
      if (value) data.append(element('dt',label),element('dd',value));
    }
    if (!data.childElementCount) return;
    const details = element('details','','interview');
    details.append(element('summary','Datos de la entrevista'),data);
    row.append(details);
  }

  function slotRow(slot) {
    const row = element('article', '', 'slot');
    row.dataset.status = slot.status;
    const when = element('div', '', 'when');
    when.append(element('h3',timeLabel(slot)));
    const person = element('div', '', 'person');
    if (slot.request) {
      const { name, phone, code } = slot.request;
      const link = element('a', phone);
      link.href = 'tel:' + phone.replace(/[^0-9+]/g, '');
      person.append(element('strong', name), link, element('small', 'Ref. ' + code));
    }
    const status = past(slot) && slot.status === 'pending' ? 'Sin confirmar' : statusText[slot.status];
    row.append(when,element('span',status,'state'));
    if (slot.request) {
      row.classList.add('occupied');
      row.append(person);
    }
    const actions = { pending: ['confirm', 'reject'], confirmed: ['cancel'], available: ['delete'], closed: ['reopen'] };
    const showFumus = canOpenFumus && slot.status === 'confirmed' && slot.request;
    if (showFumus || !archived(slot)) {
      const controls = element('div', '', 'actions');
      if (showFumus) {
        const open = element('button','Ficha Fumus','primary');
        open.type = 'button';
        open.dataset.action = 'fumus';
        open.setAttribute('aria-label','Ficha Fumus · ' + slot.request.name + ' ' + timeLabel(slot));
        open.setAttribute('aria-haspopup','dialog');
        open.onclick = () => {
          if (!busy && canOpenFumus) fumus.open({id:slot.request.id});
        };
        controls.append(open);
      }
      for (const key of archived(slot) ? [] : actions[slot.status]) {
        const button = element('button', actionText[key][0], key === 'confirm' ? 'primary' : key === 'delete' ? 'withdraw' : key === 'reopen' ? 'reopen' : 'negative');
        button.type = 'button';
        button.dataset.action = key;
        button.setAttribute('aria-label',actionText[key][0] + ' · ' + (slot.request?.name || '') + ' ' + timeLabel(slot));
        button.setAttribute('aria-haspopup', 'dialog');
        button.addEventListener('click', () => showReview(slot, key));
        controls.append(button);
      }
      row.append(controls);
    }
    if (slot.request) {
      addInterview(row,slot.request.interview);
      row.append(notifications(slot));
    }
    return row;
  }

  // Los días son fechas civiles de Maracaibo. Usar UTC en los cálculos evita
  // que la zona horaria del dispositivo cambie el día del calendario.
  const dayValue = date => new Date(date + 'T12:00:00Z');
  const iso = date => date.toISOString().slice(0,10);
  const titleCase = text => text[0].toUpperCase()+text.slice(1);
  const monthFormat = new Intl.DateTimeFormat('es-VE',{month:'long',year:'numeric',timeZone:'UTC'});
  const views = { pending:'Por confirmar', confirmed:'Entrevistas confirmadas', history:'Historial', free:'Turnos libres' };
  const tidy = value => value.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f\s()+-]/g,'');
  const narrow = matchMedia('(max-width: 62rem)');
  const calendar = byId('calendar');
  let view = 'day';
  let date;
  let month;
  let dates = [];

  function activeDays() {
    const start = dayValue(schedule.today < firstDay ? firstDay : schedule.today);
    // Incluya los días retirados por completo para poder abrirlos de nuevo.
    const all = new Set(schedule.slots.filter(s => !archived(s)).map(s => s.date));
    for (let i=0; i<28; i++, start.setUTCDate(start.getUTCDate()+1)) {
      if ([2,3,4].includes(start.getUTCDay()) && !past({ date:iso(start),start:'11:30' })) all.add(iso(start));
    }
    return [...all].sort();
  }

  function nearest() {
    return dates.find(day => schedule.slots.some(s => s.date === day && !archived(s))) || dates[0];
  }

  function pickDay(value) {
    date = value;
    month = date.slice(0,7);
    view = 'day';
  }

  function drawCalendar() {
    const first = dayValue(month + '-01');
    byId('month').textContent = titleCase(monthFormat.format(first));
    const offset = (first.getUTCDay()+6)%7;
    const items = [];
    for (let i=0;i<offset;i++) items.push(element('span'));
    for (let d=1; ;d++) {
      const current = new Date(first);
      current.setUTCDate(d);
      const key = iso(current);
      if (!key.startsWith(month)) break;
      if (!dates.includes(key)) {
        items.push(element('span',String(d)));
        continue;
      }
      const slots = schedule.slots.filter(s => s.date === key && !archived(s));
      const pending = slots.filter(s => s.status === 'pending').length;
      const button = element('button',String(d),slots.length ? 'open-date' : '');
      button.type = 'button';
      button.dataset.date = key;
      button.setAttribute('aria-pressed',String(key===date));
      button.setAttribute('aria-label',dateLabel(key) + (pending ? ', por confirmar ' + pending : '') + (!slots.length ? ', sin turnos' : ''));
      if (pending) button.classList.add('waiting');
      if (key === schedule.today) button.setAttribute('aria-current','date');
      button.addEventListener('click',()=>selectDay(key));
      items.push(button);
    }
    byId('dates').replaceChildren(...items);
    byId('prev-month').disabled = !dates.some(day=>day.slice(0,7)<month);
    byId('next-month').disabled = !dates.some(day=>day.slice(0,7)>month);
  }

  function selectDay(value) {
    if (!value) return;
    pickDay(value);
    if (narrow.matches) calendar.open = false;
    render();
    byId('view-title').focus({preventScroll:!narrow.matches});
  }

  function stepMonth(direction) {
    const months = [...new Set(dates.map(day=>day.slice(0,7)))];
    month = months[months.indexOf(month)+direction] || month;
    drawCalendar();
  }

  function setView(next) {
    resetFilters();
    view = next;
    if (view==='day') month=date.slice(0,7);
    byId('feedback').textContent = '';
    render();
  }

  function render() {
    if (!schedule) return;
    const daily = view === 'day';
    const items = schedule.slots;
    const pending = items.filter(s=>s.status==='pending' && !past(s)).length;
    byId('pending-count').textContent = pending;
    byId('pending-count').classList.toggle('has-requests',pending>0);
    document.querySelectorAll('[data-view]').forEach(button=>{
      button.setAttribute('aria-pressed',String(view===button.dataset.view));
    });
    byId('filters').hidden = daily;
    byId('person-filter').hidden = view === 'free';
    calendar.hidden = byId('day-nav').hidden = !daily;
    byId('all-free').hidden = !daily;
    const query = tidy(filters.search.value);
    const chosen = filters.date.value;
    byId('clear').hidden = !chosen && !query;
    const fragment = document.createDocumentFragment();
    let rows;
    if (daily) {
      drawCalendar();
      const position = dates.indexOf(date);
      byId('previous').disabled=position<=0;
      byId('next').disabled=position>=dates.length-1;
      const active = items.filter(slot=>slot.date===date && !archived(slot));
      rows = intervals.filter(s=>!past({date,start:s.start})).map(s=>
        active.find(other=>other.start===s.start) || { ...s,date,status:'closed' });
      const open = active.filter(s=>s.status==='available').length;
      const booked = active.length-open;
      byId('view-title').textContent = titleCase(dateLabel(date));
      byId('count').textContent = (open===1 ? '1 turno libre' : open+' turnos libres') +
        (booked ? ' · '+booked+(booked===1 ? ' solicitud' : ' solicitudes') : '');
    } else {
      rows = items.filter(s=>{
        if (chosen && chosen!==s.date) return false;
        if (view==='history' ? !archived(s) : archived(s) || s.status!==(view==='free'?'available':view)) return false;
        return !query || (s.request && [s.request.name,s.request.phone,s.request.code].some(text=>tidy(text).includes(query)));
      });
      if (view==='history') rows.reverse();
      byId('view-title').textContent=views[view];
      byId('count').textContent = view==='history'
        ? 'Citas de los últimos 30 días y solicitudes rechazadas o canceladas.'
        : (rows.length===1 ? '1 resultado' : rows.length+' resultados') + (chosen ? ' · '+dateLabel(chosen) : ' · Todas las fechas');
    }
    let previous;
    for (const slot of rows) {
      if (!daily && previous!==slot.date) {
        fragment.append(element('h3',titleCase(dateLabel(slot.date)),'day'));
        previous=slot.date;
      }
      fragment.append(slotRow(slot));
    }
    if (!rows.length) {
      const empty = { pending:'No hay solicitudes por confirmar.', confirmed:'Aún no hay entrevistas confirmadas.',
        history:'Todavía no hay entrevistas en el historial.', free:'No quedan turnos libres.', day:'Las entrevistas del día ya terminaron.' };
      const box = element('div','','empty');
      box.append(element('p',chosen||query ? 'No hay resultados con esos filtros.' : empty[view]));
      const back = element('button','Ver agenda por día');
      back.type = 'button';
      back.addEventListener('click',()=>setView('day'));
      box.append(back);
      fragment.append(box);
    }
    list.replaceChildren(fragment);
  }

  byId('previous').addEventListener('click',()=>selectDay(dates[dates.indexOf(date)-1]));
  byId('next').addEventListener('click',()=>selectDay(dates[dates.indexOf(date)+1]));
  byId('nearest').addEventListener('click',()=>selectDay(nearest()));
  byId('prev-month').addEventListener('click',()=>stepMonth(-1));
  byId('next-month').addEventListener('click',()=>stepMonth(1));
  document.querySelectorAll('[data-view]').forEach(button=>{
    button.addEventListener('click',()=>setView(button.dataset.view));
  });
  narrow.addEventListener('change',()=>{ calendar.open=!narrow.matches; });
  calendar.open=!narrow.matches;

  async function loadSchedule(message = '', background = false) {
    const current = ++refreshId;
    // La Agenda también funciona de manera independiente. La consulta de
    // permisos no trae datos de fichas ni información de otros usuarios.
    const [next, access] = await Promise.all([
      api('schedule'), fumus ? fumusApi('fumus/access', {}).catch(() => null) : null
    ]);
    if (current !== refreshId) return;
    const allowed = access ? access.allowed === true : canOpenFumus;
    // No interrumpir la lectura, el foco o los desplegables sin cambios.
    if (background && Date.now() < nextStart && allowed === canOpenFumus &&
        JSON.stringify(next) === JSON.stringify(schedule)) return;
    if (!allowed && canOpenFumus) fumus.close();
    canOpenFumus = allowed;
    byId('fumus-help').hidden = !allowed;
    schedule = next;
    // La cita pasa al historial al comenzar, incluso si nadie editó la agenda.
    nextStart = schedule.slots.reduce((time,slot) => archived(slot) ? time : Math.min(time, startsAt(slot)), Infinity);
    dates = activeDays();
    if (!dates.includes(date)) {
      date = nearest();
      month = date.slice(0,7);
    }
    byId('access').hidden = byId('loading').hidden = true;
    byId('panel').hidden = byId('logout').hidden = false;
    byId('mode').textContent = schedule.demo
      ? 'Demostración. Use solo datos ficticios. Los avisos de WhatsApp se simulan.'
      : '';
    byId('mode').hidden = !schedule.demo;
    byId('phone-note').hidden = schedule.whatsapp;
    render();
    if (!background) byId('feedback').textContent = message;
  }

  async function afterChange(dialog, message) {
    dialog.close();
    byId('panel-error').textContent = '';
    try {
      await loadSchedule(message);
      byId('feedback').focus();
    } catch (error) {
      if (error.status === 401) return showLogin('Su sesión venció. Vuelva a iniciar sesión.');
      schedule.slots = [];
      list.replaceChildren();
      byId('count').textContent = '';
      byId('panel-error').textContent = message + ' Actualice la agenda para ver los cambios.';
      byId('panel-error').focus();
    }
  }

  function showReview(slot, key) {
    if (busy) return;
    selected = { slot, key };
    const [, title, description] = actionText[key];
    byId('review-heading').textContent = title;
    byId('review-slot').textContent = (slot.request ? slot.request.name + ' · ' : '') +
      dateLabel(slot.date) + ' · ' + timeLabel(slot);
    let note = '';
    if (slot.request) {
      if (schedule.demo) note = ' Esta acción es de prueba.';
      else if (!schedule.whatsapp || !slot.request.consent) note = ' Avise por teléfono a la persona solicitante.';
      else if (key === 'reject' || key === 'cancel') note = ' Revise los avisos en el historial. Si no se envió el cambio, avise por teléfono.';
    }
    byId('review-detail').textContent = description + note;
    byId('review-confirm').textContent = title;
    byId('review-confirm').classList.toggle('danger', !['confirm','reopen'].includes(key));
    byId('review-error').textContent = '';
    review.showModal();
  }

  byId('review-confirm').addEventListener('click', () => run(async () => {
    const { slot, key } = selected;
    if (key === 'delete') await api('slots/' + encodeURIComponent(slot.id), 'DELETE');
    else if (key === 'reopen') await api('slots', 'POST', { date:slot.date, start:slot.start, end:slot.end });
    else await api('requests/' + encodeURIComponent(slot.request.id), 'POST', { action: key });
    const manual = slot.request && (!schedule.whatsapp || !slot.request.consent);
    const preferred = callbackTimes[slot.request?.interview?.callback];
    const detail = manual ? ' Avise por teléfono a ' + slot.request.name + ' al ' + slot.request.phone +
      (preferred ? ', ' + preferred.toLowerCase() : '.') : '';
    await afterChange(review, actionText[key][3] + ' ' + titleCase(dateLabel(slot.date)) + ' · ' + timeLabel(slot) + detail);
  }, 'review-error'));

  review.addEventListener('close', clearReview);
  document.querySelectorAll('[data-dismiss]').forEach(button => {
    button.addEventListener('click', () => button.closest('dialog').close());
  });
  document.querySelectorAll('dialog').forEach(dialog => {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  });

  const firstDay = '2027-01-05';
  const times = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00'];
  const intervals = times.slice(0, -1).map((start, index) => ({ start, end: times[index + 1] }));

  function availableIntervals(date) {
    const active = schedule.slots.filter(slot => slot.date === date && !archived(slot));
    return intervals.filter(slot => !past({ date, start: slot.start }) &&
      !active.some(other => other.start < slot.end && other.end > slot.start));
  }

  function updateTimes() {
    const { date, start } = slotForm.elements;
    const day = new Date(date.value + 'T12:00:00Z').getUTCDay();
    const previous = start.value;
    let message = '';
    if (date.value && date.value < date.min) message = 'Elija una fecha a partir del ' + dateLabel(date.min) + '.';
    else if (day < 2 || day > 4) message = 'Elija una fecha de martes a jueves.';
    const choices = date.value && !message ? availableIntervals(date.value) : [];
    if (date.value && !message && !choices.length) message = 'No quedan turnos por publicar para este día.';
    byId('slot-error').textContent = message;
    start.replaceChildren(...choices.map(slot => new Option(timeLabel(slot), slot.start)));
    if (choices.some(slot => slot.start === previous)) start.value = previous;
    if (!choices.length) start.add(new Option('Elija una fecha disponible', ''));
    start.disabled = !choices.length;
    return choices;
  }
  byId('new-slot').addEventListener('click', () => {
    slotForm.reset();
    const date = slotForm.elements.date;
    date.min = schedule.today > firstDay ? schedule.today : firstDay;
    if (filters.date.value >= date.min) date.value = filters.date.value;
    updateTimes();
    slotDialog.showModal();
  });
  slotForm.elements.date.addEventListener('change', updateTimes);
  slotForm.elements.start.addEventListener('change', () => { byId('slot-error').textContent = ''; });
  slotForm.addEventListener('submit', event => {
    event.preventDefault();
    const start = slotForm.elements.start.value;
    const choices = updateTimes();
    const interval = choices.find(item => item.start === start);
    if (!interval) {
      if (choices.length) byId('slot-error').textContent = 'Elija un horario disponible.';
      return;
    }
    const slot = { date: slotForm.elements.date.value, ...interval };
    run(async () => {
      await api('slots', 'POST', slot);
      resetFilters();
      pickDay(slot.date);
      await afterChange(slotDialog, 'Turno publicado para el ' + dateLabel(slot.date) + ', ' + timeLabel(slot));
    }, 'slot-error');
  });

  filters.date.addEventListener('change', render);
  filters.search.addEventListener('input',render);
  byId('clear').addEventListener('click', () => { resetFilters(); render(); (view==='free'?filters.date:filters.search).focus(); });
  byId('refresh').addEventListener('click', () => run(() => loadSchedule('Agenda actualizada.')));
  function setSize(large) {
    document.documentElement.classList.toggle('large',large);
    byId('size-switch').setAttribute('aria-pressed',String(large));
  }
  try { setSize(localStorage.getItem('agenda-letra')==='grande'); } catch { setSize(false); }
  byId('size-switch').addEventListener('click',()=>{
    const large = !document.documentElement.classList.contains('large');
    setSize(large);
    try { localStorage.setItem('agenda-letra',large?'grande':'normal'); } catch { /* Pestaña privada */ }
  });
  byId('help').addEventListener('click',()=>{
    byId('login-help').hidden=!!schedule;
    byId('panel-help').hidden=!schedule;
    byId('guide').showModal();
  });
  function togglePassword(visible) {
    byId('password').type=visible?'text':'password';
    byId('show-password').querySelector('span').textContent=visible?'Ocultar':'Mostrar';
  }
  byId('show-password').addEventListener('click',()=>togglePassword(byId('password').type==='password'));
  login.addEventListener('submit', event => {
    event.preventDefault();
    const credentials = Object.fromEntries(new FormData(login));
    login.elements.password.value = '';
    togglePassword(false);
    run(async () => {
      await api('login', 'POST', credentials);
      await loadSchedule();
      login.reset();
      byId('panel-heading').focus();
    }, 'login-error');
  });
  byId('logout').addEventListener('click', () => run(async () => {
    showLogin();
    try { await api('logout', 'POST', {}); }
    catch { byId('login-error').textContent = 'Se cerró el panel en esta pestaña. No se pudo comprobar el cierre en el servidor.'; }
  }, 'login-error'));

  // Evitar que el historial del navegador restaure datos de una sesión anterior.
  const fumus = window.AGENDA_STANDALONE ? null : window.createFumus?.({api:fumusApi});
  byId('activation-help').hidden = !fumus;
  window.addEventListener('pagehide', () => showLogin());
  window.addEventListener('agenda-expired', () => showLogin('Su sesión venció o cambió su acceso. Inicie sesión de nuevo.'));
  async function checkSession() {
    try {
      await loadSchedule();
    } catch (error) {
      showLogin(error.status === 401 ? '' : 'No se pudo comprobar la sesión. Intente iniciar sesión.');
    }
  }
  checkSession();
  let checking = false;
  async function refreshAccess() {
    if (!schedule || busy || checking || document.hidden) return;
    checking = true;
    const active = session;
    try {
      await loadSchedule('',true);
    } catch (error) {
      if (active !== session || busy) return;
      if (error.status === 401) showLogin('Su sesión venció. Inicie sesión de nuevo.');
      else byId('panel-error').textContent = 'No se pudo actualizar la agenda. Compruebe la conexión y pulse Actualizar.';
    } finally { checking = false; }
  }
  window.addEventListener('focus', refreshAccess);
  document.addEventListener('visibilitychange', refreshAccess);
  setInterval(refreshAccess,30000);
})();
