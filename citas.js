(function () {
  'use strict';

  const field = id => document.getElementById('booking-' + id);
  const form = field('form');
  const month = field('month');
  const days = field('days');
  const hours = field('hours');
  const submit = field('submit');
  const fullName = field('name');
  const phone = field('phone');
  const email = field('email');
  const year = field('year');
  const yearInCaracas = new Intl.DateTimeFormat('es-VE', { timeZone:'America/Caracas', year:'numeric' });
  const optionalFields = ['topic','marriage','year','place','civil','callback','email'];
  const consent = field('consent');
  const error = field('error');
  const conflict = field('conflict');
  const unavailable = field('unavailable');
  const success = field('success');
  let byDate = new Map();
  let selectedDate;
  let attempt;

  // Fechas civiles de Maracaibo. Evitar convertirlas a la zona horaria del visitante.
  const dayFormat = new Intl.DateTimeFormat('es-VE', { dateStyle: 'full', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat('es-VE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const weekdayFormat = new Intl.DateTimeFormat('es-VE', { weekday: 'long', timeZone: 'UTC' });
  function dateText(date, format = dayFormat) {
    const text = format.format(new Date(date + 'T00:00:00Z'));
    return text[0].toUpperCase() + text.slice(1);
  }
  function timeText(slot) {
    const start = slot.start.replace(/^0/, '');
    const end = slot.end.replace(/^0/, '');
    return end === '12:00' ? start + ' a. m. – 12 m.' : start + ' – ' + end + ' a. m.';
  }

  async function request(path, payload) {
    const headers = { Accept: 'application/json' };
    if (window.AGENDA_PUBLIC_KEY) headers.apikey = window.AGENDA_PUBLIC_KEY;
    if (payload) headers['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const result = await fetch((window.AGENDA_API || '') + path, {
        method: payload ? 'POST' : 'GET',
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal
      });
      const data = await result.json();
      return { ok: result.ok, status: result.status, data };
    } finally {
      clearTimeout(timeout);
    }
  }

  function choice(name, value, index) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = name;
    radio.value = value;
    radio.required = true;
    label.append(radio);
    label.style.setProperty('--slot-delay', Math.min(7, index) * 25 + 'ms');
    return label;
  }

  function showTimes(date) {
    selectedDate = date;
    field('day-summary').textContent = dateText(date);
    field('hour-summary').textContent = 'Elija un horario.';
    field('slot-error').textContent = '';
    hours.replaceChildren();
    byDate.get(date).forEach((slot, index) => {
      const label = choice('slotId', slot.id, index);
      label.firstElementChild.setAttribute('aria-describedby', 'booking-slot-error');
      label.append(timeText(slot));
      hours.append(label);
    });
  }

  function showDates(preferred) {
    const dates = [...byDate.keys()].filter(date => date.startsWith(month.value));
    const selected = dates.includes(preferred) ? preferred : dates[0];
    days.replaceChildren();
    dates.forEach((date, index) => {
      const label = choice('date', date, index);
      const number = document.createElement('b');
      number.textContent = date.slice(-2);
      label.firstElementChild.checked = date === selected;
      label.firstElementChild.setAttribute('aria-label', dateText(date));
      label.append(dateText(date, weekdayFormat), number);
      days.append(label);
    });
    showTimes(selected);
  }

  function showSchedule(slots) {
    byDate = new Map();
    const months = new Set();
    slots.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    for (const slot of slots) {
      if (!byDate.has(slot.date)) byDate.set(slot.date, []);
      byDate.get(slot.date).push(slot);
      months.add(slot.date.slice(0, 7));
    }
    month.replaceChildren();
    for (const key of months) month.add(new Option(dateText(key + '-01', monthFormat), key));
    if (selectedDate && months.has(selectedDate.slice(0, 7))) month.value = selectedDate.slice(0, 7);
    month.hidden = months.size === 1;
    field('month-name').hidden = !month.hidden;
    field('month-name').textContent = month.selectedOptions[0].text;
    showDates(selectedDate);
  }

  async function loadSchedule(focus = false) {
    form.hidden = true;
    unavailable.hidden = true;
    field('loading').hidden = false;
    try {
      const { ok, data } = await request('/api/slots');
      if (!ok || !Array.isArray(data.slots)) throw new Error();
      field('demo').hidden = !data.demo;
      if (!data.slots.length) {
        unavailable.querySelector('h2').textContent = 'No hay horarios disponibles por ahora';
        unavailable.hidden = false;
      } else {
        const showOptIn = data.whatsapp || data.demo;
        field('opt-in').hidden = !showOptIn;
        field('manual').hidden = !!showOptIn;
        if (!showOptIn) consent.checked = false;
        showSchedule(data.slots);
        form.hidden = false;
      }
    } catch {
      unavailable.querySelector('h2').textContent = 'No pudimos consultar la agenda';
      unavailable.hidden = false;
    } finally {
      field('loading').hidden = true;
    }
    if (focus) {
      if (!conflict.hidden) conflict.focus();
      else if (!unavailable.hidden) unavailable.querySelector('h2').focus();
      else (month.hidden ? days.querySelector('input:checked') : month).focus();
    }
  }

  function normalizePhone(input) {
    const number = input.replace(/[\s().-]/g, '');
    if (/^0?[24]\d{9}$/.test(number)) return '+58' + number.replace(/^0/, '');
    if (/^\+?58[24]\d{9}$/.test(number)) return number.replace(/^\+?/, '+');
    return /^\+(?!58)[1-9]\d{7,14}$/.test(number) ? number : '';
  }

  function invalid(input, message) {
    input.setAttribute('aria-invalid', String(Boolean(message)));
    document.getElementById(input.id + '-error').textContent = message;
  }

  function payloadForSubmission() {
    const slotId = hours.querySelector('input:checked')?.value;
    const name = fullName.value.trim().replace(/\s+/g, ' ');
    const number = normalizePhone(phone.value);
    const validName = name.length >= 2 && name.length <= 100 && /\p{L}/u.test(name) && !/[\p{Cc}<>]/u.test(name);
    field('slot-error').textContent = slotId ? '' : 'Seleccione la hora de su entrevista.';
    invalid(fullName, validName ? '' : 'Indique su nombre completo.');
    invalid(phone, number ? '' : 'Revise el número e incluya el código de país si está fuera de Venezuela.');
    const interview = {};
    for (const key of optionalFields) {
      const value = field(key).value.trim();
      if (value) interview[key] = value;
    }
    const latest = Number(yearInCaracas.format(new Date()));
    const validYear = !interview.year || (/^\d{4}$/.test(interview.year) && +interview.year >= 1900 && +interview.year <= latest);
    const validEmail = !interview.email || (email.validity.valid && /^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(interview.email));
    invalid(year, validYear ? '' : 'Indique un año entre 1900 y ' + latest + ' o deje este campo en blanco.');
    invalid(email, validEmail ? '' : 'Revise el correo electrónico o deje este campo en blanco.');
    if (!slotId || !validYear || !validName || !number || !validEmail) {
      const target = !slotId ? hours.querySelector('input') : !validYear ? year : !validName ? fullName : !number ? phone : email;
      target.focus();
      return null;
    }
    return { slotId, name, phone: number, interview, consent: consent.checked && !field('opt-in').hidden };
  }

  function showReceipt(data, optedIn) {
    const { slot, code, whatsapp, demo } = data;
    if (!['pending','confirmed'].includes(data.status) || !slot || !code) throw new Error();
    const confirmed = data.status === 'confirmed';
    success.querySelector('h2').textContent = confirmed ? 'Entrevista confirmada' : 'Pendiente de confirmación';
    field('code').textContent = code;
    field('appointment').textContent = dateText(slot.date) + ' · ' + timeText(slot);
    field('demo').hidden = !demo;
    if (demo) {
      success.querySelector('h2 + p').textContent = 'Esta es una solicitud de prueba. No se ha reservado una cita real.';
      field('next').textContent = 'Los avisos de WhatsApp se simulan en esta demostración.';
    } else if (confirmed) {
      field('next').textContent = 'El Tribunal confirmó su entrevista. Acuda al Palacio Arzobispal en el horario indicado.';
    } else {
      field('next').textContent = optedIn && whatsapp
        ? 'Autorizó los avisos por WhatsApp. Espere la confirmación antes de acudir.'
        : 'Consulte por teléfono si su entrevista está confirmada antes de acudir.';
    }
    attempt = null;
    form.reset();
    form.hidden = true;
    success.hidden = false;
    success.querySelector('h2').focus();
  }

  function setSending(sending) {
    form.setAttribute('aria-busy', String(sending));
    for (const element of form.elements) element.disabled = sending;
    submit.querySelector('.btn-label').textContent = sending ? 'Enviando solicitud…' : 'Solicitar entrevista';
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.hidden || submit.disabled) return;
    error.hidden = true;
    conflict.hidden = true;
    const payload = payloadForSubmission();
    if (!payload) return;
    setSending(true);
    try {
      // Si se perdió la respuesta, repetir exactamente la solicitud con la misma clave.
      const signature = JSON.stringify(payload);
      if (attempt?.signature !== signature) attempt = { signature, id: crypto.randomUUID() };
      const { ok, data, status } = await request('/api/requests', { ...payload, requestId: attempt.id });
      if (ok) {
        showReceipt(data, payload.consent);
      } else if (status === 409) {
        conflict.textContent = data.error || 'Ese turno ya no está disponible. Elija otro horario.';
        conflict.hidden = false;
        await loadSchedule(true);
      } else {
        error.textContent = data.error || 'No pudimos enviar la solicitud. Inténtelo de nuevo.';
        error.hidden = false;
      }
    } catch {
      error.textContent = 'No pudimos verificar la recepción de su solicitud. Vuelva a enviarla sin modificar los datos o llame al +58 414-367-6212.';
      error.hidden = false;
    } finally {
      setSending(false);
      if (!error.hidden) error.focus();
    }
  });

  [fullName, phone, year, email].forEach(input => input.addEventListener('input', () => invalid(input, '')));
  month.addEventListener('change', () => showDates());
  days.addEventListener('change', event => showTimes(event.target.value));
  hours.addEventListener('change', event => {
    field('slot-error').textContent = '';
    conflict.hidden = true;
    const slot = byDate.get(selectedDate).find(item => item.id === event.target.value);
    field('hour-summary').textContent = timeText(slot);
  });
  field('retry').addEventListener('click', () => {
    conflict.hidden = true;
    loadSchedule(true);
  });
  loadSchedule();
})();
