// El servidor ya ha aplicado los permisos. Los filtros solo acotan la selección.
window.createBoard = function (helpers) {
  'use strict';
  const {node,stages,dateLabel,openCase,complete} = helpers;
  const $ = id => document.getElementById(id);
  const levels = ['', '30d','3m','5m','6m'];
  const level = row => levels.indexOf(row.inactivity || '');
  const overdue = row => row.deadlines.some(d => d.daysLeft < 0);
  const due = row => row.deadlines.some(d => d.daysLeft === 0);
  const soon = row => row.deadlines.some(d => d.daysLeft > 0 && d.daysLeft <= 7);
  const metrics = [
    ['all','Activas',() => true],
    ['late','Con atraso',overdue],
    ['today','Vencen hoy',due],
    ['week','Próximos 7 días',soon],
    ['inactive','Sin actividad',row => !!row.inactivity],
    ['review','Por revisar',row => row.pendingReviews > 0]
  ];
  const plural = (n,one,many) => n + ' ' + (n===1 ? one : many);
  const days = n => plural(n,'día','días');
  const normal = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const urgent = row => row.inactivity === '6m' || overdue(row);
  const attention = row => row.inactivity || overdue(row) || due(row) || soon(row);
  const priority = row => urgent(row) ? 0 : due(row) ? 1 : row.inactivity === '5m' ? 2 :
    soon(row) ? 3 : row.inactivity ? 4 : row.pendingReviews ? 5 : 6;
  const byPriority = (a,b) => priority(a)-priority(b) ||
    (a.deadlines[0]?.daysLeft ?? Infinity)-(b.deadlines[0]?.daysLeft ?? Infinity) ||
    b.daysInactive-a.daysInactive || a.protocol.localeCompare(b.protocol);
  let rows = new Map(), snapshot, detailSnapshot, role, metric = 'all';

  function dueLabel(item) {
    const n = item.daysLeft;
    if (n < 0) return 'Venció hace ' + days(-n);
    if (!n) return 'Vence hoy';
    return n === 1 ? 'Vence mañana' : 'Vence en ' + days(n);
  }

  function inactivity(row) {
    const text = { '30d':'30 días o más', '3m':'3 meses o más', '5m':'5 meses o más', '6m':'6 meses o más · Revisar' };
    return text[row.inactivity];
  }

  function notice(id) {
    const row = rows.get(id);
    if (!row || !attention(row)) return null;
    const flags = [];
    if (row.inactivity) flags.push('Sin actividad · ' + inactivity(row));
    if (row.deadlines[0]?.daysLeft <= 7) flags.push(dueLabel(row.deadlines[0]));
    return node('p',flags.join(' · '),urgent(row) ? 'case-alert late' : 'case-alert');
  }

  function taskLine(item) {
    const li = node('li');
    const status = item.daysLeft < 0 ? 'late' : item.daysLeft <= 7 ? 'near' : '';
    li.append(node('strong',dueLabel(item)+' · '+dateLabel(item.dueDate),status),node('p',item.title));
    return li;
  }

  function renderRow(row) {
    const item = node('article','','board-row');
    const caption = node('div','','board-caption');
    caption.append(node('span',row.protocol),node('h3',row.title),node('p',stages[row.stage]));
    if (role !== 'asesor') caption.append(node('strong',row.advisorName || 'Sin asignar'));
    if (row.pendingReviews) caption.append(node('p',plural(row.pendingReviews,'avance','avances')+' por revisar','review-label'));
    const last = node('div','','board-last');
    last.append(node('span','Última actividad','compact-label'));
    if (row.registrationOnly) last.append(node('small','Desde el registro'));
    last.append(node('strong',dateLabel(row.lastActivity)));
    if (row.inactivity) last.append(node('p',inactivity(row),row.inactivity === '6m' ? 'late' : 'near'));
    last.append(node('small',row.daysInactive ? 'Hace ' + days(row.daysInactive) : 'Hoy'));
    const tasks = node('div','','board-dates');
    tasks.append(node('span','Vencimientos','compact-label'));
    if (row.deadlines.length) {
      const list = node('ul');
      list.append(...row.deadlines.map(taskLine));
      tasks.append(list);
    } else tasks.append(node('p','Sin plazos pendientes','hint'));
    item.append(caption,last,tasks);
    if (role !== 'vicario') {
      const button = node('button','Abrir');
      button.type = 'button';
      button.setAttribute('aria-label','Abrir causa ' + row.protocol);
      button.setAttribute('aria-haspopup','dialog');
      button.onclick = () => openCase(row.id);
      item.append(button);
    }
    return item;
  }

  function render() {
    const owner = $('board-owner').value;
    const term = normal($('board-search').value.trim());
    const minLevel = levels.indexOf($('board-period').value);
    const group = Array.from(rows.values()).filter(row =>
      (!owner || (row.advisorId || 'none') === owner) &&
      level(row) >= minLevel && normal(row.protocol+' '+row.title).includes(term)
    );
    const controls = $('board-metrics');
    for (const [key,label,test] of metrics) {
      let button = controls.querySelector('[data-metric="'+key+'"]');
      if (!button) {
        button = node('button');
        button.type = 'button';
        button.dataset.metric = key;
        button.setAttribute('aria-controls','board-list');
        button.append(node('strong'),node('span',label));
        button.onclick = () => {
          metric = key;
          render();
        };
        controls.append(button);
      }
      button.setAttribute('aria-pressed',String(metric===key));
      button.firstChild.textContent = group.filter(test).length;
    }
    const selected = metrics.find(([key]) => key === metric);
    const visible = group.filter(selected[2]).sort(byPriority);
    const critical = visible.filter(row => row.inactivity==='6m').length;
    const count = visible.filter(attention).length;
    $('board-intro').textContent = critical
      ? plural(critical,'causa lleva','causas llevan')+' seis meses o más sin actividad. Se requiere revisión.'
      : count ? plural(count,'causa requiere','causas requieren')+' atención por inactividad o vencimiento.'
      : visible.length ? 'Sin avisos de inactividad ni plazos próximos o vencidos.' : '';
    $('board-intro').classList.toggle('late',!!critical);
    $('board-clear').hidden = !(term || minLevel || owner || metric!=='all');
    $('board-results').textContent = plural(visible.length,'causa','causas') + ' · ' +
      (metric==='all' ? 'Por orden de prioridad' : selected[1]);
    const list = $('board-list');
    list.classList.toggle('read-only',role==='vicario');
    list.replaceChildren();
    if (!visible.length) {
      list.append(node('p',rows.size ? 'Ninguna causa coincide con estos filtros.' : 'No hay causas activas para mostrar.','empty'));
      return;
    }
    const head = node('div','','board-head');
    head.setAttribute('aria-hidden','true');
    head.append(node('span',role==='asesor' ? 'Causa y etapa' : 'Causa y asesor'),
      node('span','Última actividad'),node('span','Vencimientos pendientes'));
    list.append(head,...visible.map(renderRow));
  }

  function reset() {
    $('board-search').value = $('board-period').value = $('board-owner').value = '';
    metric = 'all';
  }
  $('board-owner').onchange = $('board-period').onchange = $('board-search').oninput = render;
  $('board-clear').onclick = () => {
    reset();
    render();
    $('board-search').focus();
  };

  function update(data,currentRole) {
    const next = JSON.stringify(data);
    if (snapshot === next && role === currentRole) return false;
    role = currentRole;
    snapshot = next;
    rows = new Map(data.rows.map(row => [row.id,row]));
    const owners = new Map();
    for (const row of data.rows) {
      const id = row.advisorId || 'none';
      if (!owners.has(id)) owners.set(id,{name:row.advisorName || 'Sin asignar',count:0});
      owners.get(id).count++;
    }
    const select = $('board-owner');
    const previous = select.value;
    $('board-owner-field').hidden = role==='asesor';
    select.replaceChildren(new Option('Todos los asesores',''));
    if (role!=='asesor') {
      for (const [id,info] of [...owners].sort((a,b) => a[1].name.localeCompare(b[1].name,'es'))) {
        select.add(new Option(info.name+' ('+info.count+')',id));
      }
      if (owners.has(previous)) select.value = previous;
    }
    const count = data.rows.filter(attention).length;
    const badge = $('alert-count');
    badge.textContent = count;
    badge.hidden = !count;
    badge.setAttribute('aria-label',plural(count,'causa con alertas','causas con alertas'));
    $('board-date').textContent = 'Maracaibo · ' + dateLabel(data.today) + (role==='vicario' ? ' · Solo lectura' : '');
    render();
    return true;
  }

  function closeForm() {
    $('deadline-form').reset();
    $('deadline-form').hidden = true;
    $('new-deadline').hidden = false;
    $('new-deadline').setAttribute('aria-expanded','false');
    $('deadline-error').textContent = '';
  }
  $('new-deadline').onclick = () => {
    $('deadline-status').textContent = '';
    $('deadline-form').hidden = false;
    $('new-deadline').setAttribute('aria-expanded','true');
    $('new-deadline').hidden = true;
    $('deadline-title').focus();
  };
  $('discard-deadline').onclick = () => {
    closeForm();
    $('new-deadline').focus();
  };
  function clearDetail() {
    detailSnapshot = null;
    closeForm();
    $('deadlines').hidden = true;
    $('deadline-list').replaceChildren();
    $('deadline-status').textContent = '';
  }

  function detail(selected) {
    const row = rows.get(selected.id);
    if (!row || role==='vicario' || selected.stage==='archivada') return clearDetail();
    const next = JSON.stringify([row.id,row.deadlines]);
    if (detailSnapshot === next) return;
    detailSnapshot = next;
    $('deadlines').hidden = false;
    $('deadline-date').min = selected.year + '-01-01';
    const list = $('deadline-list');
    list.replaceChildren();
    if (!row.deadlines.length) list.append(node('li','Sin plazos pendientes.','hint'));
    for (const item of row.deadlines) {
      const li = taskLine(item);
      const mark = node('button','Marcar como cumplido');
      mark.type = 'button';
      mark.setAttribute('aria-expanded','false');
      const confirmation = node('div','','confirm-deadline');
      const cancel = node('button','Volver');
      const confirm = node('button','Confirmar cumplimiento','primary');
      confirm.type = cancel.type = 'button';
      confirmation.hidden = true;
      confirmation.append(node('p','Se retirará el aviso. Si hubo una gestión, registre el avance por separado.'),cancel,confirm);
      mark.onclick = () => {
        mark.hidden = true;
        mark.setAttribute('aria-expanded','true');
        confirmation.hidden = false;
        cancel.focus();
      };
      cancel.onclick = () => {
        mark.hidden = false;
        mark.setAttribute('aria-expanded','false');
        confirmation.hidden = true;
        mark.focus();
      };
      confirm.onclick = () => complete(item.id);
      li.append(mark,confirmation);
      list.append(li);
    }
  }

  function clear() {
    snapshot = role = null;
    rows.clear();
    reset();
    clearDetail();
    for (const id of ['board-metrics','board-results','board-date','board-intro','board-owner','board-list','alert-count']) {
      $(id).replaceChildren();
    }
    $('alert-count').hidden = true;
    $('alert-count').removeAttribute('aria-label');
  }

  return {update,notice,detail,clearDetail,clear,closeForm};
};
