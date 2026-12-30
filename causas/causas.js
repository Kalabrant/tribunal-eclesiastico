(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const roles = {coordinador:'Coordinación', notaria:'Notaría', asesor:'Asesor', vicario:'Vicario Judicial'};
  const stages = {
    recibida:'Recibida en el Tribunal', citaciones:'Citaciones en curso',
    instruccion:'Instrucción en curso', peritaje:'Peritaje en curso',
    estudio:'En estudio', firmada:'Sentencia firmada', notificacion:'Notificación', archivada:'Archivada'
  };
  const timeZone = 'America/Caracas';
  const date = new Intl.DateTimeFormat('es-VE', {timeZone, dateStyle:'medium', timeStyle:'short'});
  const isoDay = new Intl.DateTimeFormat('sv-SE', {timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
  const today = () => isoDay.format(new Date());
  const dateLabel = value => value.split('-').reverse().join('/');
  const currentYear = () => new Intl.DateTimeFormat('es-VE', {timeZone,year:'numeric'}).format(new Date());
  const coordinator = () => profile?.role === 'coordinador';
  const vicar = () => profile?.role === 'vicario';
  const staff = () => coordinator() || profile?.role === 'notaria';
  const dialogs = [...document.querySelectorAll('dialog')];
  let profile, selected, member, change, memberAction;
  let cases = [], team = [];
  let generation = 0, refreshId = 0, busy = false;
  let progressSnapshot, reportRequest;
  const board = window.createBoard({
    node, stages, dateLabel,
    openCase:id => run(() => detail(id)),
    complete:id => saveDeadline('deadlines/'+encodeURIComponent(id)+'/complete',{},'Plazo cumplido.')
  });
  const folder = window.createFolder($('folder-dialog'),{
    api,
    qr(canvas,url) {
      const code = window.qrcode(0,'M');
      code.addData(url,'Byte');
      code.make();
      const n = code.getModuleCount(), unit = 8;
      canvas.width = canvas.height = (n+8)*unit;
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0,0,canvas.width,canvas.height);
      context.fillStyle = '#082f25';
      for (let y=0;y<n;y++) for (let x=0;x<n;x++) {
        if (code.isDark(y,x)) context.fillRect((x+4)*unit,(y+4)*unit,unit,unit);
      }
    }
  });
  $('open-folder').onclick = () => {
    if (profile && !vicar() && selected) folder.open(selected,profile.role);
  };
  const search = window.createDocumentSearch({
    api,node,
    openFolder: item => run(async () => {
      await detail(item.caseId);
      if (profile && !vicar() && selected) await folder.open(selected,profile.role,item.id);
    })
  });
  $('folder-dialog').addEventListener('close',() => search.refresh());
  const fumus = window.createFumus({
    api,afterChange: () => { if (staff()) refresh(true); }
  });
  const interviews = window.createInterviewList({
    api,open:fumus.open,openCase:id => run(() => detail(id))
  });
  $('open-fumus').onclick = () => {
    if (staff() && selected) fumus.open({caseId:selected.id});
  };

  function node(tag, value = '', className = '') {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function button(action, label, name, onClick) {
    const control = node('button', label);
    control.type = 'button';
    control.dataset.action = action;
    control.setAttribute('aria-label', label + ' · ' + name);
    control.setAttribute('aria-haspopup','dialog');
    control.addEventListener('click', onClick);
    return control;
  }

  function options(select, choices, value = '') {
    select.replaceChildren(...choices.map(([id,text]) => new Option(text,id)));
    if (choices.some(([id]) => id === value)) select.value = value;
  }

  function togglePassword(control, visible) {
    $(control.getAttribute('aria-controls')).type = visible ? 'text' : 'password';
    control.textContent = visible ? 'Ocultar' : 'Mostrar';
  }

  function access(activation, email = '') {
    $('activate').reset();
    $('login').reset();
    document.querySelectorAll('[data-reveal]').forEach(control => togglePassword(control, false));
    $('activate').hidden = !activation;
    $('login').hidden = activation;
    $('activated').hidden = true;
    $('access-heading').textContent = activation ? 'Activar mi cuenta' : 'Gestión de causas';
    $('access-intro').textContent = activation
      ? 'Use el código que recibió de coordinación y elija una contraseña personal.'
      : 'Ingrese con su cuenta personal del Tribunal para consultar los expedientes a su cargo.';
    $('show-activation').textContent = activation ? 'Volver al inicio de sesión' : 'Activar mi cuenta';
    $(activation ? 'activation-email' : 'email').value = email;
    $('login-error').textContent = '';
    $('access').hidden = false;
  }

  function clearDialog(dialog) {
    dialog.querySelectorAll('form').forEach(form => form.reset());
    dialog.querySelectorAll('.error').forEach(error => { error.textContent = ''; });
    if (dialog === $('case-dialog')) $('advisor').replaceChildren();
    if (dialog === $('detail-dialog')) {
      folder.close();
      $('open-fumus').hidden = true;
      selected = change = null;
      for (const id of ['detail-title','detail-data','history-list','change-value','change-hint']) $(id).replaceChildren();
      $('change-form').hidden = true;
      progressSnapshot = null;
      progressForm(false);
      $('progress-list').replaceChildren();
      $('progress-status').textContent = '';
      board.clearDetail();
    }
    if (dialog === $('member-dialog')) {
      member = memberAction = null;
      for (const id of ['member-person','issued-code','member-note']) $(id).textContent = '';
      $('issued-code').hidden = true;
    }
  }

  function signOut(message = '') {
    interviews.close();
    fumus.close();
    search.close();
    folder.close();
    generation++;
    refreshId++;
    profile = null;
    cases = [];
    team = [];
    board.clear();
    clearReport();
    dialogs.forEach(dialog => {
      dialog.close();
      clearDialog(dialog);
    });
    $('search-form').reset();
    for (const id of ['case-list','case-count','team-list','current-user','advisor-filter','feedback','panel-error']) {
      $(id).replaceChildren();
    }
    $('panel').hidden = $('logout').hidden = true;
    access(false);
    $('login-error').textContent = message;
  }

  // Una respuesta anterior al cierre de sesión nunca debe repoblar la página.
  async function api(path, body) {
    const session = generation;
    const result = await window.causasAPI(path, body);
    if (session !== generation) throw new Error();
    return result;
  }

  function report(error, id) {
    const label = $(id);
    label.textContent = error.message || 'No se pudo completar la operación. Inténtelo de nuevo.';
    if (!label.closest('[hidden]')) label.focus();
  }

  async function run(task, errorId = 'panel-error') {
    if (busy) return;
    busy = true;
    refreshId++;
    const session = generation;
    $(errorId).textContent = $('feedback').textContent = '';
    const controls = [...document.querySelectorAll('button:not(:disabled):not(#logout):not(#size-switch)')];
    controls.forEach(button => { button.disabled = true; });
    try {
      await task();
    } catch (error) {
      if (session !== generation) return;
      if (error.status === 401 || error.status === 403) {
        signOut(error.message);
      } else if (profile && (error.status === 404 || (selected && error.status === 409))) {
        $('detail-dialog').close();
        $('member-dialog').close();
        await refresh(true);
        if (session === generation) report(error, 'panel-error');
      } else report(error, errorId);
    } finally {
      controls.forEach(button => { button.disabled = false; });
      busy = false;
    }
  }

  function show(dialog) {
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  dialogs.forEach(dialog => {
    dialog.addEventListener('close', () => { if (!dialog.open) clearDialog(dialog); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  });
  document.querySelectorAll('[data-dismiss]').forEach(control => {
    control.addEventListener('click', () => control.closest('dialog').close());
  });

  function section(view = 'cases') {
    const teamView = coordinator() && view==='team';
    const boardView = vicar() || view==='monitor';
    const documentView = !vicar() && view==='documents';
    const interviewView = staff() && view==='interviews';
    const caseView = !(teamView || boardView || documentView || interviewView);
    search.close();
    interviews.close();
    $('tabs').hidden = vicar();
    $('team-tab').hidden = !coordinator();
    $('documents-tab').hidden = vicar();
    $('documents-tab').setAttribute('aria-pressed',String(documentView));
    $('documents').hidden = !documentView;
    $('interviews-tab').hidden = !staff();
    $('interviews-tab').setAttribute('aria-pressed',String(interviewView));
    $('interviews').hidden = !interviewView;
    $('cases-tab').setAttribute('aria-pressed',String(caseView));
    $('monitor-tab').setAttribute('aria-pressed',String(boardView));
    $('team-tab').setAttribute('aria-pressed',String(teamView));
    $('new-case').hidden = !staff() || !caseView;
    $('report-open').hidden = teamView || vicar() || documentView || interviewView;
    $('new-advisor').hidden = $('team').hidden = !teamView;
    $('cases').hidden = !caseView;
    $('monitor').hidden = !boardView;
    $('advisor-field').hidden = !staff();
    $('panel-heading').textContent = interviewView ? 'Entrevistas Fumus' : documentView ? 'Buscar en expedientes' : boardView ? 'Tablero de seguimiento' :
      teamView ? 'Equipo del Tribunal' : staff() ? 'Gestión de causas' : 'Mis causas';
    $('feedback').textContent = '';
    if (documentView) search.open(staff());
    if (interviewView) interviews.show();
  }

  const normalize = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
  const labelAdvisor = id => {
    const advisor = team.find(item => item.id === id);
    if (!advisor) return id ? 'Asesor no disponible' : 'Sin asignar';
    return advisor.name + (advisor.active ? '' : ' (acceso suspendido)');
  };
  const advisors = (activeOnly = true) => team
    .filter(person => person.role === 'asesor' && (!activeOnly || person.active))
    .map(person => [person.id,labelAdvisor(person.id)]);

  function renderCases() {
    const query = normalize($('search').value.trim());
    const stage = $('stage-filter').value;
    const advisor = $('advisor-filter').value;
    const rows = cases.filter(item =>
      (!stage || item.stage === stage) && (!advisor || (item.advisorId || 'none') === advisor)
      && normalize(item.protocol + ' ' + item.title).includes(query));
    $('reset-search').hidden = !(stage || advisor || query);
    $('case-count').textContent = rows.length === 1 ? '1 causa' : rows.length + ' causas';
    const list = $('case-list');
    list.replaceChildren();
    if (!rows.length) {
      const empty = node('div','','empty');
      empty.append(node('h2', cases.length ? 'Sin coincidencias' :
        staff() ? 'Aún no hay causas registradas' : 'Aún no tiene causas asignadas'));
      empty.append(node('p', cases.length ? 'Pruebe con otro nombre, protocolo o filtro.' :
        staff() ? 'Use «Nueva causa» para registrar la primera.' : 'Cuando Notaría le asigne una causa, aparecerá aquí.'));
      list.append(empty);
      return;
    }
    const headings = node('div','','case-head');
    headings.setAttribute('aria-hidden','true');
    headings.append(node('span','Causa y protocolo'), node('span','Etapa'));
    if (staff()) headings.append(node('span','Asesor'));
    list.append(headings);
    list.classList.toggle('with-advisor',staff());
    for (const item of rows) {
      const row = node('article','','case-row');
      const caption = node('div');
      caption.append(node('h2',item.title), node('p',item.protocol + ' · ' + item.year));
      const notice = board.notice(item.id);
      if (notice) caption.append(notice);
      row.append(caption, node('span', stages[item.stage], 'phase'));
      if (staff()) row.append(node('span',labelAdvisor(item.advisorId),'owner'));
      row.append(button('detail','Abrir',item.protocol,() => run(() => detail(item.id))));
      list.append(row);
    }
  }

  function renderTeam() {
    const list = $('team-list');
    list.replaceChildren();
    if (!coordinator()) return;
    if (!team.length) list.append(node('p','Use «Nuevo asesor» para registrar al primer asesor.','empty'));
    for (const person of team) {
      const row = node('article','','team-row');
      const caption = node('div');
      caption.append(node('h2',person.name),node('p',roles[person.role] + ' · ' + person.email));
      const actions = node('div','','actions');
      if (person.active && !person.activated) {
        const issue = button('issue','Generar código',person.name,() => review(person,'issue'));
        issue.className = 'primary';
        actions.append(issue);
      }
      const toggle = button('access',person.active ? 'Suspender' : 'Reactivar',person.name,() => review(person,'access'));
      toggle.className = person.active ? 'negative' : '';
      actions.append(toggle);
      row.append(caption, node('span', !person.active ? 'Suspendida' : person.activated ? 'Activa' : 'Por activar',
        person.activated && person.active ? 'phase' : 'phase attention'),actions);
      list.append(row);
    }
  }

  const unavailable = 'No se pudo actualizar la información. Compruebe la conexión y pulse Actualizar.';
  async function refresh(force = false) {
    if (!profile) return;
    const request = ++refreshId;
    let data, monitoring;
    try {
      [data,monitoring] = await Promise.all([vicar() ? null : api('cases'),api('monitor')]);
    } catch (error) {
      if (request !== refreshId) return;
      if ([401,403].includes(error.status)) return signOut(error.message);
      // Si no se puede verificar el acceso, retirar los expedientes hasta recuperar la conexión.
      cases = [];
      team = [];
      board.clear();
      search.clear();
      interviews.clear();
      dialogs.forEach(dialog => dialog.close());
      for (const id of ['case-count','case-list','team-list','advisor-filter']) $(id).replaceChildren();
      $('panel-error').textContent = unavailable;
      return;
    }
    if (request !== refreshId) return;
    if ($('panel-error').textContent === unavailable) $('panel-error').textContent = '';
    const newAlerts = board.update(monitoring,profile.role);
    if (vicar()) return;
    search.refresh();
    interviews.refresh();
    const changed = selected && !data.cases.some(item => item.id === selected.id && item.revision === selected.revision);
    if (changed) {
      folder.close();
      $('detail-dialog').close();
      $('feedback').textContent = 'La causa ha cambiado. Consulte el listado actualizado.';
    } else if (selected && $('detail-dialog').open) {
      board.detail(selected);
      await Promise.all([updateProgress(selected.id,request),folder.refresh()]);
    }
    if (request !== refreshId) return;
    if (!force && !newAlerts && $('panel-error').textContent === '' && JSON.stringify(data.cases) === JSON.stringify(cases)
        && JSON.stringify(data.advisors) === JSON.stringify(team) && $('case-list').childElementCount) return;
    cases = data.cases;
    team = data.advisors;
    options($('advisor-filter'), [['','Todos'],['none','Sin asignar'],...advisors(false)], $('advisor-filter').value);
    renderCases();
    renderTeam();
  }

  async function saved(dialog, message) {
    dialog.close();
    clearDialog(dialog);
    $('feedback').textContent = message;
    $('panel-error').textContent = '';
    await refresh(true);
    $('panel-heading').focus();
  }

  for (const view of ['cases','interviews','documents','monitor','team']) {
    $(view+'-tab').onclick = () => { if (profile) section(view); };
  }
  $('refresh').onclick = () => run(() => refresh(true));
  $('search-form').onsubmit = event => event.preventDefault();
  $('search-form').oninput = renderCases;
  $('reset-search').onclick = () => {
    $('search-form').reset();
    renderCases();
    $('search').focus();
  };

  $('new-case').onclick = () => {
    if (!staff()) return;
    $('year').max = $('year').value = currentYear();
    options($('stage'),Object.entries(stages));
    options($('advisor'),[['','Sin asignar'],...advisors()]);
    show($('case-dialog'));
  };
  $('case-form').onsubmit = event => {
    event.preventDefault();
    if (!staff()) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    run(async () => {
      await api('cases',{protocol:data.protocol.trim(), title:data.title.trim(), year:Number(data.year),
        stage:data.stage, advisorId:data.advisorId || null});
      $('search-form').reset();
      await saved($('case-dialog'),'Causa registrada.');
    },'case-error');
  };

  async function detail(id) {
    if (vicar()) return;
    const path = 'cases/' + encodeURIComponent(id);
    const [data,activity] = await Promise.all([api(path),api(path+'/progress')]);
    selected = data.case;
    $('open-fumus').hidden = true;
    if (staff()) {
      api('fumus/linked',{caseId:id}).then(data=>{
        if (staff() && selected?.id===id) $('open-fumus').hidden=!data.linked;
      }).catch(()=>{ /* El resto de la causa sigue disponible si falla la comprobación. */ });
    }
    $('detail-title').textContent = selected.title;
    const fields = [['Protocolo',selected.protocol],['Año de inicio',selected.year],['Etapa',stages[selected.stage]]];
    if (staff()) fields.push(['Asesor',labelAdvisor(selected.advisorId)]);
    for (const [label,text] of fields) {
      const pair = node('div');
      pair.append(node('dt',label),node('dd',text));
      $('detail-data').append(pair);
    }
    $('edit-actions').hidden = !staff();
    board.detail(selected);
    progressForm(false);
    renderProgress(activity.progress);
    $('history').hidden = !staff() || !data.history?.length;
    if (staff()) for (const item of data.history || []) {
      const event = node('li');
      event.append(node('strong',stages[item.stage]));
      if (item.fromName !== item.toName) {
        event.append(node('p', (item.fromName || 'Sin asignar') + ' → ' + (item.toName || 'Sin asignar')));
      }
      if (item.reason) event.append(node('p',item.reason));
      event.append(node('small',date.format(new Date(item.at)) + ' · ' + item.actorName));
      $('history-list').append(event);
    }
    show($('detail-dialog'));
  }

  function canAddProgress() {
    return profile?.role === 'asesor' && selected?.advisorId === profile.id && selected.stage !== 'archivada';
  }

  function saveDeadline(path,data,message) {
    if (!selected || vicar() || selected.stage === 'archivada') return;
    const id = selected.id;
    run(async () => {
      await api(path,data);
      board.closeForm();
      await refresh(true);
      if (selected?.id === id && $('detail-dialog').open) {
        $('deadline-status').textContent = message;
        $('deadline-status').focus();
      }
    },'deadline-error');
  }
  $('deadline-form').onsubmit = event => {
    event.preventDefault();
    if (!selected) return;
    const title = $('deadline-title').value.trim();
    if (!title) {
      $('deadline-error').textContent = 'Indique la tarea pendiente.';
      $('deadline-title').focus();
      return;
    }
    saveDeadline('cases/'+encodeURIComponent(selected.id)+'/deadlines',
      {title,dueDate:$('deadline-date').value},'Plazo registrado.');
  };

  function progressForm(open) {
    $('progress-form').reset();
    $('progress-form').hidden = !open;
    $('new-progress').hidden = open || !canAddProgress();
    $('new-progress').setAttribute('aria-expanded',String(open));
    $('progress-error').textContent = '';
    if (open) {
      $('progress-status').textContent = '';
      $('progress-date').min = selected.year + '-01-01';
      $('progress-date').max = $('progress-date').value = today();
      $('progress-due').min = $('progress-date').value;
      $('progress-text').focus();
    }
  }

  function progressEntry(item, allowReview) {
    const row = node('li');
    const line = node('div','','progress-line');
    const who = staff() && item.authorName ? ' · ' + item.authorName : '';
    line.append(node('strong',dateLabel(item.date) + who));
    const status = item.reviewedAt ? 'Revisado' : 'Por revisar';
    line.append(node('span',status,item.reviewedAt ? 'phase' : 'phase attention'));
    row.append(line,node('p',item.summary,'summary-text'));
    if (item.nextStep) {
      const next = node('p','', 'next-step');
      next.append(node('strong','Próximo paso · '),item.nextStep);
      if (item.dueDate) next.append(node('strong',' · ' + dateLabel(item.dueDate)));
      row.append(next);
    }
    const recorded = isoDay.format(new Date(item.recordedAt));
    if (recorded !== item.date) row.append(node('small','Registrado el ' + dateLabel(recorded)));
    if (item.reviewedAt) {
      const reviewer = item.reviewerName ? ' · ' + item.reviewerName : '';
      row.append(node('small','Revisión del ' + date.format(new Date(item.reviewedAt)) + reviewer));
    } else if (allowReview && staff()) {
      const review = button('review','Marcar como revisado',dateLabel(item.date),() => {
        if (!staff() || !selected) return;
        const id = selected.id;
        run(async () => {
          await api('progress/' + encodeURIComponent(item.id) + '/review',{});
          await refreshAfterProgress(id,'Avance revisado. La etapa se mantiene.');
        },'progress-error');
      });
      review.removeAttribute('aria-haspopup');
      row.append(review);
    }
    return row;
  }

  function renderProgress(items) {
    const snapshot = JSON.stringify(items);
    if (snapshot === progressSnapshot) return;
    progressSnapshot = snapshot;
    const list = $('progress-list');
    list.replaceChildren(...items.map(item => progressEntry(item,true)));
    if (!items.length) list.append(node('li','Aún no hay avances registrados.','hint'));
  }

  async function refreshAfterProgress(id,message) {
    await refresh(true);
    if (selected?.id !== id || !$('detail-dialog').open) return;
    $('progress-status').textContent = message;
    $('progress-status').focus();
  }

  async function updateProgress(id,request) {
    try {
      const data = await api('cases/' + encodeURIComponent(id) + '/progress');
      if (request !== refreshId || selected?.id !== id || !$('detail-dialog').open) return;
      renderProgress(data.progress);
    } catch (error) {
      if (request !== refreshId || selected?.id !== id) return;
      $('detail-dialog').close();
      $('panel-error').textContent = error.message;
      if (error.status === 404) await refresh(true);
    }
  }

  $('new-progress').onclick = () => {
    if (canAddProgress()) progressForm(true);
  };
  $('discard-progress').onclick = () => {
    progressForm(false);
    $('new-progress').focus();
  };
  $('progress-date').oninput = () => { $('progress-due').min = $('progress-date').value; };
  $('progress-form').oninput = () => { $('progress-error').textContent = ''; };
  $('progress-form').onsubmit = event => {
    event.preventDefault();
    if (!canAddProgress()) return;
    const id = selected.id;
    const data = {
      date:$('progress-date').value, summary:$('progress-text').value.trim(),
      nextStep:$('progress-next').value.trim() || null, dueDate:$('progress-due').value || null
    };
    if (data.summary.length < 3 || (data.dueDate && !data.nextStep)) {
      $('progress-error').textContent = data.summary.length < 3
        ? 'Describa el avance con al menos tres caracteres.'
        : 'Escriba el próximo paso o deje la fecha prevista en blanco.';
      $(data.summary.length < 3 ? 'progress-text' : 'progress-next').focus();
      return;
    }
    run(async () => {
      await api('cases/' + encodeURIComponent(id) + '/progress',data);
      progressForm(false);
      await refreshAfterProgress(id,data.dueDate
        ? 'Avance registrado y plazo añadido a Vencimientos.'
        : 'Avance registrado. Queda pendiente de revisión.');
    },'progress-error');
  };

  function startChange(operation) {
    if (!staff() || !selected) return;
    const assigning = operation === 'assign';
    change = operation;
    $('edit-actions').hidden = true;
    $('change-form').hidden = false;
    $('change-error').textContent = '';
    $('change-label').textContent = assigning ? 'Nuevo asesor' : 'Nueva etapa';
    $('change-hint').textContent = assigning
      ? 'El asesor anterior perderá el acceso a la causa cuando guarde el cambio.'
      : 'El cambio quedará registrado en el historial de la causa.';
    options($('change-value'), assigning ? [['','Sin asignar'],...advisors()] : Object.entries(stages),
      assigning ? selected.advisorId || '' : selected.stage);
    $('change-value').focus();
  }
  $('assign').onclick = () => startChange('assign');
  $('change-stage').onclick = () => startChange('stage');
  $('discard').onclick = () => {
    $('change-form').reset();
    $('change-form').hidden = true;
    $('change-error').textContent = '';
    $('edit-actions').hidden = false;
    $(change === 'assign' ? 'assign' : 'change-stage').focus();
  };
  $('change-form').onsubmit = event => {
    event.preventDefault();
    if (!staff() || !selected) return;
    const value = $('change-value').value, reason = $('reason').value.trim();
    const assigning = change === 'assign';
    if (value === (assigning ? selected.advisorId || '' : selected.stage)) {
      $('change-error').textContent = assigning ? 'Elija otro asesor o «Sin asignar».' : 'Elija una etapa diferente.';
      $('change-value').focus();
      return;
    }
    const data = assigning ? {advisorId:value || null} : {stage:value};
    run(async () => {
      await api('cases/' + encodeURIComponent(selected.id) + '/' + change,{revision:selected.revision, reason, ...data});
      await saved($('detail-dialog'),assigning ? 'Asignación actualizada.' : 'Etapa actualizada.');
    },'change-error');
  };

  $('new-advisor').onclick = () => {
    if (coordinator()) show($('advisor-dialog'));
  };
  $('advisor-form').onsubmit = event => {
    event.preventDefault();
    if (!coordinator()) return;
    run(async () => {
      await api('advisors',{name:$('advisor-name').value.trim(), email:$('advisor-email').value.trim()});
      await saved($('advisor-dialog'),'Asesor registrado. Genere su código de activación en la lista.');
    },'advisor-error');
  };

  function review(person, action) {
    if (!coordinator()) return;
    member = person;
    memberAction = action;
    const issuing = action === 'issue';
    const title = issuing ? 'Generar código' : person.active ? 'Suspender acceso' : 'Reactivar acceso';
    $('member-heading').textContent = title;
    $('member-person').textContent = person.name + ' · ' + person.email;
    $('member-note').textContent = issuing
      ? 'El código se mostrará una sola vez. Todo código anterior dejará de funcionar.'
      : person.active ? 'Esta persona perderá el acceso al sistema de causas. Sus asignaciones se conservarán.'
      : 'Esta persona volverá a tener acceso según su perfil y sus asignaciones.';
    $('member-confirm').hidden = false;
    $('member-confirm').textContent = title;
    $('member-confirm').className = !issuing && person.active ? 'danger' : 'primary';
    $('member-back').textContent = 'Volver';
    show($('member-dialog'));
  }
  $('member-confirm').onclick = () => {
    if (!coordinator() || !member) return;
    const url = 'advisors/' + encodeURIComponent(member.id) + '/' + memberAction;
    run(async () => {
      if (memberAction === 'issue') {
        const {code} = await api(url,{});
        $('member-heading').textContent = 'Código de activación';
        $('member-note').textContent = 'Entréguelo únicamente a esta persona por un medio privado. Podrá utilizarlo en «Activar mi cuenta» durante 24 horas.';
        $('member-confirm').hidden = true;
        $('member-back').textContent = 'Cerrar y ocultar código';
        $('issued-code').textContent = code;
        $('issued-code').hidden = false;
      } else {
        const active = !member.active;
        await api(url,{active});
        await saved($('member-dialog'),active ? 'Acceso reactivado.' : 'Acceso suspendido.');
      }
    },'member-error');
  };

  $('show-activation').onclick = () => {
    const activate = $('activate').hidden;
    access(activate, $(activate ? 'email' : 'activation-email').value);
    $('access-heading').focus();
  };
  document.querySelectorAll('[data-reveal]').forEach(control => {
    control.onclick = () => togglePassword(control, $(control.getAttribute('aria-controls')).type === 'password');
  });

  $('activate').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const email = $('activation-email').value.trim();
      const password = $('new-password').value;
      if (password !== $('repeat-password').value) throw new Error('Las contraseñas deben coincidir.');
      if (Array.from(password.trim()).length < 12) throw new Error('Use al menos 12 caracteres en su contraseña.');
      if (new TextEncoder().encode(password).length > 72) throw new Error('Elija una contraseña más corta, de al menos 12 caracteres.');
      await api('activate',{email, password, code:$('activation-code').value.trim()});
      access(false,email);
      $('activated').hidden = false;
      $('password').focus();
    },'login-error');
  };
  $('login').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const {profile:identity} = await api('login',{email:$('email').value.trim(), password:$('password').value});
      profile = identity;
      $('login').reset();
      $('access').hidden = true;
      $('logout').hidden = $('panel').hidden = false;
      $('current-user').textContent = profile.name + ' · ' + roles[profile.role];
      section();
      await refresh(true);
      if (profile) $('panel-heading').focus();
    },'login-error');
  };

  function clearReport() {
    reportRequest = null;
    $('report-view').hidden = true;
    $('report-output').replaceChildren();
    $('report-advisor').replaceChildren();
    $('report-form').reset();
    $('report-error').textContent = '';
    $('report-print').hidden = true;
  }

  function renderReport(data,filter) {
    const output = $('report-output');
    const period = new Date(data.month + '-01T12:00:00Z');
    const month = period.toLocaleDateString('es-VE',{timeZone,month:'long',year:'numeric'});
    const name = !staff() ? profile.name : filter ? labelAdvisor(filter) : 'Todos los asesores y causas sin asignar';
    const rows = data.rows;
    const active = rows.filter(row => row.stage !== 'archivada');
    const count = rows.reduce((total,row) => total + row.progress.length,0);
    const pending = rows.reduce((total,row) => total + row.progress.filter(entry => !entry.reviewedAt).length,0);
    const timeLabel = date.format(new Date(data.generatedAt));
    const lastDay = new Date(Date.UTC(period.getUTCFullYear(),period.getUTCMonth()+1,0,12));
    const cutoff = data.closed
      ? 'Mes cerrado al ' + dateLabel(isoDay.format(lastDay)) + ' · Generado el ' + timeLabel
      : 'Mes en curso · Actualizado el ' + timeLabel;
    output.replaceChildren(
      node('h2',month.charAt(0).toUpperCase()+month.slice(1)+' · '+name),
      node('p',cutoff+' (Maracaibo)','report-cut'),
      node('p',rows.length + (rows.length === 1 ? ' causa' : ' causas') + ' · ' +
        count + (count === 1 ? ' avance registrado' : ' avances registrados') +
        (pending ? ' · ' + pending + ' por revisar' : ''),'report-summary')
    );
    if (rows.length === 0) {
      output.append(node('p','Sin causas para el período y el perfil seleccionados.'));
      return;
    }
    const sets = [
      ['Activas con avances',active.filter(row => row.progress.length)],
      ['Activas sin avances',active.filter(row => !row.progress.length)],
      ['Archivadas este mes',rows.filter(row => row.stage === 'archivada')]
    ];
    for (const [title,items] of sets) {
      if (!items.length) continue;
      const group = node('section','','report-group');
      group.append(node('h3',title + ' (' + items.length + ')'));
      for (const item of items) {
        const row = node('article','','report-row');
        const caption = node('div','','report-case');
        caption.append(node('strong',item.protocol),node('h4',item.title));
        if (staff()) caption.append(node('p',item.advisorName || 'Sin asignar','report-owner'));
        row.append(caption,node('p',stages[item.stage],'report-stage'));
        if (item.progress.length) {
          const list = node('ol','','report-entries');
          list.append(...item.progress.map(info => progressEntry(info,false)));
          row.append(list);
        } else row.append(node('p','Sin avances este mes.','report-empty'));
        group.append(row);
      }
      output.append(group);
    }
    const scope = staff()
      ? 'El asesor de cada causa es el asignado al corte. Cada avance indica quién lo registró.'
      : 'Se muestran sus avances en las causas que tenía al corte y que siguen a su cargo.';
    output.append(node('p',scope+' Los avances se cuentan por mes de registro, aunque la gestión sea anterior.','report-foot'));
  }

  async function loadReport(query,interactive = false) {
    const request = ++refreshId;
    reportRequest = query;
    if (interactive) {
      $('report-print').hidden = true;
      $('report-output').replaceChildren(node('p','Consultando informe…'));
    }
    $('report-error').textContent = '';
    try {
      const suffix = query.advisor ? '/' + encodeURIComponent(query.advisor) : '';
      const data = await api('reports/' + query.month + suffix);
      if (request !== refreshId || $('report-view').hidden) return;
      renderReport(data,query.advisor);
      $('report-print').hidden = false;
      if (interactive) $('report-heading').focus();
      return true;
    } catch (error) {
      if (request !== refreshId || $('report-view').hidden) return;
      $('report-output').replaceChildren();
      $('report-print').hidden = true;
      if (error.status === 404) {
        reportRequest = null;
        $('report-error').textContent = 'No hay un informe de cierre para ese mes. Seleccione otro período.';
      } else $('report-error').textContent = error.message || 'No se pudo consultar el informe. Intente de nuevo.';
      if (interactive) $('report-error').focus();
    }
  }

  function selectedReport() {
    const month = $('report-month').value;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > today().slice(0,7)) {
      refreshId++;
      reportRequest = null;
      $('report-print').hidden = true;
      $('report-output').replaceChildren();
      $('report-error').textContent = 'Elija el mes actual o uno anterior.';
      return;
    }
    const advisor = staff() ? $('report-advisor').value : '';
    return loadReport({month,advisor},true);
  }

  $('report-open').onclick = () => {
    if (!profile || vicar()) return;
    $('panel').hidden = true;
    $('report-view').hidden = false;
    $('report-month').value = $('report-month').max = today().slice(0,7);
    $('report-advisor-field').hidden = !staff();
    const fromBoard = !$('monitor').hidden;
    $('report-back').textContent = fromBoard ? 'Volver al tablero' : 'Volver a las causas';
    const filter = fromBoard ? $('board-owner').value : $('advisor-filter').value;
    if (staff()) options($('report-advisor'),[['','Todos'],...advisors(false)],filter);
    $('report-heading').focus();
    selectedReport();
  };
  $('report-form').onsubmit = event => {
    event.preventDefault();
    selectedReport();
  };
  $('report-advisor').onchange = selectedReport;
  $('report-month').onchange = selectedReport;
  $('report-print').onclick = async () => {
    if (!reportRequest || $('report-view').hidden || $('report-print').hidden) return;
    if (await loadReport(reportRequest)) window.print();
  };
  $('report-back').onclick = async () => {
    clearReport();
    $('panel').hidden = false;
    await refresh(true);
    if (profile) $('report-open').focus();
  };

  function setSize(large) {
    document.documentElement.classList.toggle('large',large);
    $('size-switch').setAttribute('aria-pressed',String(large));
  }
  try { setSize(localStorage.getItem('causas-large') === 'true'); } catch {}
  $('size-switch').onclick = () => {
    const large = $('size-switch').getAttribute('aria-pressed') !== 'true';
    setSize(large);
    try { localStorage.setItem('causas-large',String(large)); } catch {}
  };

  $('logout').onclick = () => {
    signOut();
    const session = generation;
    window.causasAPI('logout',{}).catch(() => {
      if (generation === session && !profile) $('login-error').textContent = 'Se cerró la sesión local. No se pudo comprobar el cierre en el servidor.';
    });
    $('access-heading').focus();
  };

  function check() {
    if (!profile || busy || document.hidden) return;
    if (!$('report-view').hidden) {
      if (reportRequest) loadReport(reportRequest);
    } else refresh();
  }
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  setInterval(check,30000);
  window.addEventListener('causas-expired', () => signOut('Su sesión venció o su acceso cambió. Vuelva a ingresar.'));
  window.addEventListener('pagehide', () => signOut());
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  options($('stage-filter'),[['','Todas'],...Object.entries(stages)]);
  $('demo').hidden = !window.CAUSAS_DEMO;
  access(false);
})();
