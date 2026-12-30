// La misma ficha se abre en Agenda y en Causas. Cada panel usa su propia
// sesión en memoria. Nunca se traspasan credenciales, nombres ni códigos por URL.
(() => {
  'use strict';
  const dateLabel = iso => iso?.length===10 ? iso.split('-').reverse().join('/') : iso || '';
  function parseDate(raw) {
    const parts=raw.trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/) ||
      raw.trim().match(/^(\d{2})(\d{2})(\d{4})$/);
    const iso=parts ? [parts[3],parts[2].padStart(2,'0'),parts[1].padStart(2,'0')].join('-') : raw;
    const day=new Date(iso+'T00:00:00Z');
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number.isFinite(day.getTime()) &&
      iso>='1900-01-01' && day.toISOString().slice(0,10)===iso ? iso : '';
  }
  const clock = new Intl.DateTimeFormat('sv-SE',{
    timeZone:'America/Caracas',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  });
  const hour = time => time.replace(/^0/,'')+' a. m.';
  const visit = item => dateLabel(item.date)+' · '+hour(item.start)+' · Ref. '+item.code;
  const age = (birth,date) => birth && birth<=date ?
    String(+date.slice(0,4)-Number(birth.slice(0,4))-(date.slice(5)<birth.slice(5) ? 1 : 0)) : '';
  const node = (tag,text='',cls='') => {
    const el=document.createElement(tag);
    el.textContent=text;
    if (cls) el.className=cls;
    return el;
  };
  const names = {
    referredBy:'Remitido por', name:'Nombres y apellidos', birthDate:'Fecha de nacimiento',
    identity:'Cédula de identidad', profession:'Profesión', phone:'Teléfono', email:'Correo electrónico',
    address:'Domicilio', spouse:'Nombres y apellidos del excónyuge', parish:'Parroquia',
    diocese:'Diócesis', marriageDate:'Fecha del matrimonio', children:'Número de hijos',
    civil:'Divorcio civil', notes:'Observaciones'
  };
  const hints = {
    orientacion:'Primera orientación sobre nulidad', documentos:'Preparación de documentos',
    seguimiento:'Seguimiento de una consulta anterior', otra:'Otra consulta',
    catolico:'Matrimonio por la Iglesia católica', civil:'Solo matrimonio civil', otro:'Otro matrimonio',
    maracaibo:'Arquidiócesis de Maracaibo', venezuela:'Otra diócesis de Venezuela', exterior:'Fuera de Venezuela',
    separacion:'Separación sin divorcio', tramite:'Divorcio en trámite', divorcio:'Divorcio finalizado'
  };

  function printSheet(paper,{item,fields:f}) {
    paper.replaceChildren();
    const header=node('header');
    const crest=node('img');
    crest.alt='';
    crest.src='../logo-oficial.svg';
    const title=node('div');
    title.append(node('strong','Tribunal Eclesiástico Metropolitano de Maracaibo'),
      node('h1','Ficha previa — Entrevista Fumus'));
    header.append(crest,title);
    paper.append(header);
    function row(...columns) {
      const group=node('div','','fm-print-row');
      for (const [label,value] of columns) {
        const field=node('div');
        field.append(node('strong',label),node('span',value || ' '));
        group.append(field);
      }
      paper.append(group);
    }
    const field = key => [names[key],f[key]];
    row(['Fecha de la cita',dateLabel(item.date)],['Hora',hour(item.start)],['Referencia',item.code]);
    row(field('referredBy'),['Protocolo',item.protocol]);
    paper.append(node('h2','Parte solicitante'));
    row(field('name'));
    row(['Nacimiento',dateLabel(f.birthDate)],['Edad',age(f.birthDate,item.date)],['C. I.',f.identity]);
    row(field('profession'),field('phone'));
    row(field('email'));
    row(field('address'));
    paper.append(node('h2','Excónyuge'));
    row(['Nombres y apellidos',f.spouse]);
    paper.append(node('h2','Matrimonio'));
    row(field('parish'),field('diocese'));
    row(['Fecha',dateLabel(f.marriageDate)+(f.approximate && f.marriageDate ? ' (aprox.)' : '')],
      ['Hijos',f.children],['Divorcio civil',f.civil==='si' ? 'Sí' : f.civil==='no' ? 'No' : '']);
    const notes=node('section');
    notes.append(node('strong','Observaciones'),node('p',f.notes));
    paper.append(notes,node('footer','Uso interno · Confidencial'+(item.status==='cancelled'?' · Cita cancelada':'')));
    return crest.decode().catch(()=>{});
  }

  window.createFumus = function ({api,afterChange}) {
    const dialog=node('dialog'), paper=node('article');
    dialog.id='fumus-dialog';
    dialog.setAttribute('aria-labelledby','fm-title');
    paper.id='fumus-paper';
    document.body.append(dialog,paper);
    let current;
    const el=id=>dialog.querySelector('#fm-'+id);
    function close() {
      current=null;
      dialog.close();
      dialog.replaceChildren();
      paper.replaceChildren();
      document.body.classList.remove('fm-printing');
    }
    function tryClose() {
      if (!current || current.busy) return;
      if ((current.dirty || current.creating) &&
          !window.confirm('Hay cambios sin guardar. ¿Desea salir y descartarlos?')) return;
      close();
    }
    dialog.oncancel=event=>{event.preventDefault();tryClose();};
    window.addEventListener('pagehide',close);
    window.addEventListener('beforeunload',event=>{
      if (current?.dirty || current?.creating) {event.preventDefault();event.returnValue=true;}
    });

    function buttons(s) {
      const item=s.data?.item;
      el('close').disabled=!!s.busy && !!item;
      el('edit').inert=el('case').inert=!!s.busy;
      el('save').disabled=!!s.busy || (!!item?.revision && !s.dirty);
      el('print').disabled=el('open').disabled=!!s.busy || !!s.dirty || !item?.revision;
      el('submit').disabled=el('back').disabled=!!s.busy;
      el('edit-actions').hidden=!item || s.creating;
      el('case-actions').hidden=!s.creating;
    }
    function info(message,problem=false) {
      el('status').textContent=problem ? '' : message;
      el('error').textContent=problem ? message : '';
      if (problem) el('error').focus();
    }
    async function run(s,message,job) {
      if (s!==current || s.busy) return;
      s.busy=true;
      buttons(s);
      info(message);
      try { await job(); }
      catch (error) {
        if (s!==current) return;
        if ([401,403].includes(error.status)) {
          close();
          return;
        }
        if (error.status===404) {
          s.data=null;
          s.dirty=s.creating=false;
          el('edit').reset();
          el('edit').hidden=el('case').hidden=true;
          info('La entrevista ya no está disponible. Cierre la ficha y actualice la lista.',true);
          return;
        }
        info(error.message || 'No se pudo completar la operación. Inténtelo de nuevo.',true);
      } finally {
        if (s===current) { s.busy=false;buttons(s); }
      }
    }

    function build(s) {
      // Esta plantilla solo contiene texto fijo. Los valores del servidor se
      // asignan después mediante textContent o value.
      dialog.innerHTML = `
        <header class="fm-head">
          <div><h2 id="fm-title" tabindex="-1" autofocus>Entrevista Fumus</h2><p id="fm-visit"></p></div>
          <button type="button" id="fm-close">Cerrar</button>
        </header>
        <div class="fm-content">
          <form id="fm-edit" autocomplete="off" spellcheck="false" method="post" hidden>
            <p id="fm-notice"></p>
            <details id="fm-hints"><summary>Datos de la solicitud original</summary><p></p></details>
            <fieldset id="fm-fields">
              <legend>Parte solicitante</legend>
              <div id="fm-person" class="fm-grid"></div>
              <h3>Excónyuge</h3>
              <div id="fm-spouse-fields" class="fm-grid"></div>
              <h3>Matrimonio</h3>
              <div id="fm-marriage" class="fm-grid"></div>
            </fieldset>
          </form>
          <form id="fm-case" autocomplete="off" method="post" hidden>
            <p id="fm-case-person"></p>
            <p>La causa se registrará como recibida en el Tribunal. El asesor podrá ver el nombre y el protocolo de la causa. La ficha Fumus seguirá reservada a Notaría y Coordinación.</p>
            <div class="fm-grid">
              <div><label for="fm-protocol">N.º de protocolo</label><input id="fm-protocol" name="protocol" required minlength="2" maxlength="40"></div>
              <div><label for="fm-year">Año de inicio</label><input type="number" id="fm-year" name="year" required min="1900"></div>
              <div class="fm-wide"><label for="fm-case-title">Nombre de la causa</label><input id="fm-case-title" name="title" minlength="2" maxlength="150" required></div>
              <div class="fm-wide"><label for="fm-advisor">Asesor</label><select name="advisorId" id="fm-advisor"></select></div>
            </div>
            <label class="fm-check"><input id="fm-attended" type="checkbox" required>Confirmo que se realizó la entrevista y corresponde abrir la causa.</label>
          </form>
        </div>
        <footer class="fm-foot">
          <p id="fm-status" role="status"></p><p id="fm-error" tabindex="-1" role="alert"></p>
          <div id="fm-edit-actions" hidden>
            <button type="button" id="fm-print">Imprimir ficha</button>
            <button type="button" id="fm-open">Abrir causa</button>
            <button type="submit" class="primary" id="fm-save" form="fm-edit">Guardar ficha</button>
          </div>
          <div id="fm-case-actions" hidden>
            <button type="button" id="fm-back">Volver a la ficha</button>
            <button type="submit" class="primary" id="fm-submit" form="fm-case">Registrar causa</button>
          </div>
        </footer>`;
      function add(parent,key,max,type='text',wide=false) {
        const label=node('label',names[key]);
        const control=node(type==='textarea'||type==='select' ? type : 'input');
        if (control.tagName==='INPUT') control.type=type;
        if (max) control.maxLength=max;
        if (type==='textarea') control.rows=key==='notes'?4:2;
        if (key==='name' || key==='phone') {
          label.append(' (obligatorio)');
          control.required=true;
          control.minLength=key==='name'?2:7;
        }
        label.htmlFor=control.id='fm-'+key;
        control.name=key;
        const wrap=node('div','',wide?'fm-wide':'');
        wrap.append(label,control);
        el(parent).append(wrap);
        return control;
      }
      add('person','name',100,'text',true);
      const birthday=add('person','birthDate',10);
      birthday.placeholder='DD/MM/AAAA';
      birthday.inputMode='numeric';
      const years=node('div');
      years.append(node('span','Edad en la entrevista'),node('output','Sin calcular'));
      years.lastChild.id='fm-age';
      years.lastChild.htmlFor.add('fm-birthDate');
      el('person').append(years);
      add('person','identity',30);
      add('person','profession',100);
      add('person','phone',24,'tel');
      add('person','email',254,'email');
      add('person','address',350,'textarea',true);
      add('person','referredBy',140,'text',true);
      add('spouse-fields','spouse',150,'text',true);
      add('marriage','parish',150);
      add('marriage','diocese',150);
      const married=add('marriage','marriageDate',10);
      married.placeholder='DD/MM/AAAA o solo el año';
      married.inputMode='numeric';
      for (const date of [birthday,married]) date.onblur=()=>{
        const iso=parseDate(date.value);
        if (iso) date.value=dateLabel(iso);
      };
      const check=node('label','','fm-check');
      const approx=node('input');
      approx.type='checkbox';
      approx.name='approximate';
      approx.id='fm-approximate';
      check.append(approx,'Fecha aproximada');
      el('marriage').append(check);
      const children=add('marriage','children',2);
      children.inputMode='numeric';
      children.pattern='[0-9]{1,2}';
      const civil=add('marriage','civil',0,'select');
      for (const [key,label] of [['','Sin indicar'],['si','Sí'],['no','No']]) civil.add(new Option(label,key));
      add('marriage','notes',1000,'textarea',true);
      el('close').onclick=tryClose;
      el('edit').oninput=event=>{
        event.target.setCustomValidity('');
        married.setCustomValidity('');
        if (event.target===married) approx.checked=/^\d{4}$/.test(married.value.trim());
        updateAge(s);
        if (!s.dirty) {
          s.dirty=true;
          buttons(s);
          info('Guarde los cambios antes de imprimir o abrir una causa.');
        }
      };
    }

    function updateAge(s) {
      const years=age(parseDate(el('birthDate').value),s.data.item.date);
      el('age').value=years ? years+' años' : 'Sin calcular';
    }

    function display(s,data,message='') {
      s.data=data;
      s.dirty=s.creating=false;
      const {item,fields,hints:answers}=data;
      const cancelled=item.status==='cancelled';
      el('title').textContent='Entrevista Fumus';
      el('visit').textContent=visit(item);
      el('edit').hidden=false;
      el('case').hidden=true;
      el('case').reset();
      el('fields').disabled=cancelled;
      el('save').hidden=cancelled;
      el('open').hidden=cancelled || !!item.caseId;
      for (const [key,value] of Object.entries(fields)) {
        const input=el(key);
        input.setCustomValidity('');
        if (key==='approximate') input.checked=value;
        else input.value=key==='marriageDate' || key==='birthDate' ? dateLabel(value) : value;
      }
      updateAge(s);
      const note=cancelled ? 'Cita cancelada. La ficha solo se puede consultar e imprimir.' :
        item.caseId ? 'Causa vinculada · '+item.protocol :
        item.revision ? 'Ficha guardada. Solo Notaría y Coordinación pueden consultarla.' :
        'Revise los datos de Agenda y complete la ficha. Solo Notaría y Coordinación pueden verla.';
      el('notice').textContent=note;
      const details=[hints[answers.topic],hints[answers.marriage],hints[answers.place],
        answers.year,answers.civil==='otra' ? 'Otra situación civil' : hints[answers.civil]].filter(Boolean);
      el('hints').hidden=!details.length;
      el('hints').querySelector('p').textContent=details.join(' · ');
      el('hints').open=false;
      el('edit').parentElement.scrollTop=0;
      info(message || (item.revision ? '' : 'Guarde la ficha para imprimirla o abrir una causa.'));
      buttons(s);
      el('title').focus();
    }

    function readForm(s) {
      const fields=Object.fromEntries(new FormData(el('edit')));
      fields.approximate=el('approximate').checked;
      const invalid=(key,message)=>{
        el(key).setCustomValidity(message);
        el(key).reportValidity();
        return null;
      };
      for (const [key,value] of Object.entries(fields)) {
        if (typeof value!=='string') continue;
        fields[key]=value.trim();
        if (/[<>]/.test(value)) return invalid(key,'Quite los signos de mayor y menor que.');
      }
      if (fields.name.length<2) return invalid('name','Escriba los nombres y apellidos.');
      if (!/^\+?[\d ()-]+$/.test(fields.phone) || fields.phone.replace(/\D/g,'').length<7)
        return invalid('phone','Escriba un teléfono con al menos siete dígitos.');
      if (fields.email && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(fields.email))
        return invalid('email','Compruebe el correo electrónico.');
      const raw=fields.marriageDate, visitDate=s.data.item.date;
      if (fields.birthDate) {
        const birth=parseDate(fields.birthDate);
        if (!birth || birth>visitDate) return invalid('birthDate','Indique la fecha de nacimiento con día, mes y año, por ejemplo 15/07/1980.');
        fields.birthDate=birth;
      }
      if (raw) {
        const yearOnly=/^\d{4}$/.test(raw);
        const iso=yearOnly ? raw : parseDate(raw);
        if (yearOnly) {
          if (!fields.approximate) return invalid('marriageDate','Marque «Fecha aproximada» si solo conoce el año.');
        } else if (!iso) return invalid('marriageDate','Use día, mes y año, por ejemplo 15/07/2010, o escriba solo el año.');
        if (iso<'1900' || iso>visitDate || iso<fields.birthDate.slice(0,iso.length))
          return invalid('marriageDate','Compruebe la fecha del matrimonio, el nacimiento y la fecha de la cita.');
        fields.marriageDate=iso;
      } else fields.approximate=false;
      return fields;
    }

    function bind(s) {
      const revision=()=>({id:s.data.item.id,revision:s.data.item.revision});
      el('edit').onsubmit=event=>{
        event.preventDefault();
        if (s.busy || s.data.item.status!=='confirmed' || (s.data.item.revision && !s.dirty)) return;
        const fields=readForm(s);
        if (!fields) return;
        run(s,'Guardando la ficha…',async()=>{
          const data=await api('fumus/save',{...revision(),fields});
          if (current!==s) return;
          display(s,data,'Ficha guardada.');
          afterChange?.(data.item);
        });
      };
      el('print').onclick=()=>run(s,'Preparando la impresión…',async()=>{
        const data=await api('fumus/print',revision());
        if (current!==s) return;
        await printSheet(paper,data);
        if (current!==s) return;
        document.body.classList.add('fm-printing');
        try { window.print(); }
        finally {
          paper.replaceChildren();
          document.body.classList.remove('fm-printing');
          if (s===current) info('');
        }
      });
      el('open').onclick=()=>{
        const now=clock.format(new Date());
        if (now<s.data.item.date+' '+s.data.item.start) {
          info('Podrá abrir la causa desde el '+dateLabel(s.data.item.date)+' a las '+hour(s.data.item.start)+', después de la entrevista.');
          return;
        }
        run(s,'Consultando asesores…',async()=>{
          const data=await api('fumus/advisors',{});
          if (s!==current) return;
          el('advisor').replaceChildren(new Option('Sin asignar',''));
          for (const p of data.advisors) el('advisor').add(new Option(p.name,p.id));
          s.creating=true;
          el('case').reset();
          el('year').value=el('year').max=now.slice(0,4);
          el('case-person').textContent='Entrevista de '+s.data.fields.name;
          el('title').textContent='Abrir causa';
          el('edit').hidden=true;
          el('case').hidden=false;
          el('case').parentElement.scrollTop=0;
          el('title').focus();
          info('');
        });
      };
      el('back').onclick=()=>display(s,s.data);
      el('case').onsubmit=event=>{
        event.preventDefault();
        if (!s.creating || !el('attended').checked) return;
        const form=Object.fromEntries(new FormData(el('case')));
        run(s,'Registrando la causa…',async()=>{
          const data=await api('fumus/open',{...revision(),protocol:form.protocol.trim(),
            title:form.title.trim(),year:Number(form.year),advisorId:form.advisorId || null});
          if (s!==current) return;
          display(s,data,'Causa '+data.item.protocol+' registrada y vinculada a esta ficha.');
          afterChange?.(data.item);
        });
      };
    }

    function open(params) {
      if (current) return;
      const s=current={creating:false};
      build(s);
      bind(s);
      dialog.showModal();
      run(s,'Consultando la cita…',async()=>{
        const data=await api('fumus/detail',params);
        if (current===s) display(s,data);
      });
    }
    return {open,close};
  };

  window.createInterviewList=function ({api,open,openCase}) {
    const byId=id=>document.getElementById('int-'+id);
    const input=byId('query'), rows=byId('rows'), label=byId('total'), page=byId('pages');
    let active=false,offset=0,query='',last,serial=0;
    function clear() {
      serial++;
      last=null;
      rows.replaceChildren();
      label.textContent=byId('error').textContent='';
      page.hidden=true;
    }
    function close() {
      active=false;
      clear();
      offset=0;
      query=input.value='';
    }
    function render(data) {
      rows.replaceChildren();
      const {items,total}=data;
      label.textContent=total>25 ? (offset+1)+'–'+(offset+items.length)+' de '+total+' entrevistas' :
        total===1 ? '1 entrevista' : total+' entrevistas';
      if (!total) {
        const empty=node('div','','empty');
        empty.append(node('h2',query?'Sin coincidencias':'No hay citas confirmadas'),
          node('p',query?'Revise el nombre, la referencia o el protocolo.':'Las citas aparecerán aquí cuando Notaría las confirme en Agenda.'));
        rows.append(empty);
      }
      for (const item of items) {
        const row=node('article','','fm-row');
        const detail=node('div');
        detail.append(node('h2',item.name),node('p',visit(item)));
        const status=node('span',item.status==='cancelled'?'Cita cancelada':item.caseId?
          'Causa registrada':item.revision?'Ficha guardada':'Sin ficha');
        const actions=node('div');
        if (item.caseId) {
          const link=node('button',item.protocol,'link');
          link.type='button';
          link.setAttribute('aria-label','Ver causa '+item.protocol);
          link.onclick=()=>openCase(item.caseId);
          actions.append(link);
        }
        const label=item.revision?'Ver ficha':'Completar ficha';
        const show=node('button',label);
        show.type='button';
        show.setAttribute('aria-label',label+' · '+item.name);
        show.setAttribute('aria-haspopup','dialog');
        show.onclick=()=>open({id:item.id});
        actions.append(show);
        row.append(detail,status,actions);
        rows.append(row);
      }
      page.hidden=total<=25;
      byId('prev').hidden=!offset;
      byId('next').hidden=offset+items.length>=total;
    }
    async function refresh(explicit=false) {
      if (!active || document.hidden) return;
      if (explicit) { clear();label.textContent='Consultando entrevistas…'; }
      const ticket=++serial;
      try {
        const data=await api('fumus/list',{query,offset});
        if (ticket!==serial || !active) return;
        if (offset && !data.items.length) { offset=0;return refresh(true); }
        const snapshot=JSON.stringify(data);
        if (last!==snapshot) { last=snapshot;render(data); }
        if (explicit) label.focus();
      } catch (e) {
        if (ticket!==serial || !active) return;
        clear();
        byId('error').textContent=e.message || 'No se pudieron consultar las entrevistas. Pulse Actualizar.';
      }
    }
    byId('search').onsubmit=event=>{
      event.preventDefault();
      query=input.value.trim();
      offset=0;
      refresh(true);
    };
    byId('clear').onclick=()=>{
      query=input.value='';
      offset=0;
      refresh(true);
    };
    input.oninput=()=>{ if (!input.value && query) byId('clear').click(); };
    byId('prev').onclick=()=>{offset=Math.max(0,offset-25);refresh(true);};
    byId('next').onclick=()=>{offset+=25;refresh(true);};
    document.addEventListener('visibilitychange',()=>{ if (active && document.hidden) clear(); });
    return {close,clear,refresh,show(){active=true;input.focus();refresh();}};
  };
})();
