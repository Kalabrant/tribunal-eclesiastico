(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const login = byId('login');
  const filters = { status: byId('status-filter'), date: byId('date-filter') };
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
    cancelled: 'Cancelada', rejected: 'Rechazada'
  };
  const actionText = {
    confirm: ['Confirmar', 'Confirmar entrevista', 'La cita quedará confirmada para este horario.', 'Entrevista confirmada.'],
    reject: ['Rechazar', 'Rechazar solicitud', 'La solicitud se rechazará y el turno volverá a estar disponible.', 'Solicitud rechazada.'],
    cancel: ['Cancelar cita', 'Cancelar cita', 'La cita se cancelará y el turno volverá a estar disponible.', 'Cita cancelada.'],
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

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function api(path, method = 'GET', body) {
    const options = { method };
    if (body) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await window.agendaAdminFetch('/api/admin/' + path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'No se pudo completar la operación.');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function clearReview() {
    selected = null;
    byId('review-slot').textContent = '';
    byId('review-detail').textContent = '';
  }

  function resetFilters() {
    filters.date.value = '';
    filters.status.value = '';
  }

  function showLogin(message = '') {
    schedule = null;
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
    const controls = document.querySelectorAll('button, input, select');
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
      controls.forEach(control => { control.disabled = false; });
    }
  }

  const dateLabel = day => dayFormat.format(new Date(day + 'T12:00:00Z'));
  const timeLabel = slot => slot.start + ' – ' + slot.end;
  const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const past = slot => Date.parse(slot.date + 'T' + slot.start + ':00-04:00') <= Date.now();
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

  function slotRow(slot) {
    const row = element('article', '', 'slot');
    row.dataset.status = slot.status;
    const when = element('div', '', 'when');
    when.append(element('h3', timeLabel(slot)), element('small', (minutes(slot.end) - minutes(slot.start)) + ' min'));
    const person = element('div', '', 'person');
    if (slot.request) {
      const { name, phone, code } = slot.request;
      const link = element('a', phone);
      link.href = 'tel:' + phone.replace(/[^0-9+]/g, '');
      person.append(element('strong', name), link, element('small', 'Ref. ' + code));
    }
    const status = past(slot) && slot.status === 'pending' ? 'Sin confirmar' : statusText[slot.status];
    row.append(when, person, element('span', status, 'state'));
    const actions = { pending: ['confirm', 'reject'], confirmed: ['cancel'], available: ['delete'] };
    if (!archived(slot)) {
      const controls = element('div', '', 'actions');
      for (const key of actions[slot.status]) {
        const button = element('button', actionText[key][0], key === 'confirm' ? 'action' : 'underlined danger');
        button.type = 'button';
        button.dataset.action = key;
        button.setAttribute('aria-haspopup', 'dialog');
        button.addEventListener('click', () => showReview(slot, key));
        controls.append(button);
      }
      row.append(controls);
    }
    if (slot.request) row.append(notifications(slot));
    return row;
  }

  function render() {
    const date = filters.date.value;
    const status = filters.status.value;
    const history = status === 'history';
    byId('clear').hidden = !date && !status;
    const slots = schedule.slots.filter(slot =>
      (!date || date === slot.date) && (history ? archived(slot) : !archived(slot) && (!status || slot.status === status))
    );
    slots.sort((a, b) => (history ? -1 : 1) * (a.date + a.start).localeCompare(b.date + b.start));
    const count = slots.length === 1 ? '1 registro' : slots.length + ' registros';
    byId('count').textContent = history
      ? count + ' · Citas anteriores de los últimos 30 días y solicitudes rechazadas o canceladas.'
      : slots.length ? count : date || status ? 'No hay turnos con estos filtros.' : 'No hay turnos próximos. Publique un turno para abrir la agenda.';
    const fragment = document.createDocumentFragment();
    let currentDay;
    for (const slot of slots) {
      if (slot.date !== currentDay) {
        currentDay = slot.date;
        const day = element('h2', dateLabel(currentDay), 'day');
        if (currentDay === schedule.today) day.append(element('time', 'Hoy'));
        fragment.append(day);
      }
      fragment.append(slotRow(slot));
    }
    list.replaceChildren(fragment);
  }

  async function loadSchedule(message = '') {
    schedule = await api('schedule');
    byId('access').hidden = byId('loading').hidden = true;
    byId('panel').hidden = byId('logout').hidden = false;
    byId('mode').textContent = schedule.demo
      ? 'Demostración. Use solo datos ficticios. Los avisos de WhatsApp se simulan.'
      : schedule.whatsapp ? '' : 'Los avisos automáticos de WhatsApp están desactivados. Contacte a los solicitantes por teléfono.';
    byId('mode').hidden = !schedule.demo && schedule.whatsapp;
    render();
    byId('feedback').textContent = message;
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
    byId('review-confirm').classList.toggle('danger', key !== 'confirm');
    byId('review-error').textContent = '';
    review.showModal();
  }

  byId('review-confirm').addEventListener('click', () => run(async () => {
    const { slot, key } = selected;
    if (key === 'delete') await api('slots/' + encodeURIComponent(slot.id), 'DELETE');
    else await api('requests/' + encodeURIComponent(slot.request.id), 'POST', { action: key });
    await afterChange(review, actionText[key][3]);
  }, 'review-error'));

  review.addEventListener('close', clearReview);
  document.querySelectorAll('[data-dismiss]').forEach(button => {
    button.addEventListener('click', () => button.closest('dialog').close());
  });
  document.querySelectorAll('dialog').forEach(dialog => {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  });

  function updateDuration() {
    const { start, end } = slotForm.elements;
    const duration = minutes(end.value) - minutes(start.value);
    byId('duration').textContent = duration > 0 ? 'Duración de la entrevista · ' + duration + ' min' : '';
  }
  byId('new-slot').addEventListener('click', () => {
    slotForm.reset();
    const date = slotForm.elements.date;
    date.min = schedule.today;
    if (filters.date.value >= schedule.today) date.value = filters.date.value;
    byId('slot-error').textContent = '';
    updateDuration();
    slotDialog.showModal();
  });
  slotForm.addEventListener('input', () => {
    byId('slot-error').textContent = '';
    updateDuration();
  });
  slotForm.addEventListener('submit', event => {
    event.preventDefault();
    const slot = Object.fromEntries(new FormData(slotForm));
    const day = new Date(slot.date + 'T12:00:00Z').getUTCDay();
    const error = byId('slot-error');
    if (day === 0 || day === 6) error.textContent = 'Elija una fecha de lunes a viernes.';
    else if (slot.end <= slot.start) error.textContent = 'La hora de fin debe ser posterior al inicio.';
    else if (past(slot)) error.textContent = 'Elija una hora de inicio futura.';
    else run(async () => {
      await api('slots', 'POST', slot);
      resetFilters();
      await afterChange(slotDialog, 'Turno publicado para el ' + dateLabel(slot.date) + ', ' + timeLabel(slot) + '.');
    }, 'slot-error');
  });

  filters.date.addEventListener('change', render);
  filters.status.addEventListener('change', render);
  byId('clear').addEventListener('click', () => { resetFilters(); render(); filters.status.focus(); });
  byId('refresh').addEventListener('click', () => run(() => loadSchedule('Agenda actualizada.')));
  login.addEventListener('submit', event => {
    event.preventDefault();
    const credentials = Object.fromEntries(new FormData(login));
    login.elements.password.value = '';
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
  window.addEventListener('pagehide', () => showLogin());
  window.addEventListener('agenda-expired', () => showLogin('Su sesión venció. Inicie sesión de nuevo.'));
  async function checkSession() {
    try {
      await loadSchedule();
    } catch (error) {
      showLogin(error.status === 401 ? '' : 'No se pudo comprobar la sesión. Intente iniciar sesión.');
    }
  }
  checkSession();
  window.addEventListener('pageshow', event => { if (event.persisted) checkSession(); });
})();
