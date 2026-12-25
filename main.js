(function () {
  'use strict';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const mobile = window.matchMedia('(max-width: 900px)');
  const hamburger = document.querySelector('.btn-hamburger');
  const drawer = document.getElementById('nav-drawer');
  const background = document.querySelectorAll('main, .site-footer');

  function setMenu(open, animate = false) {
    if (open === !drawer.hidden) return;
    drawer.hidden = !open;
    hamburger.setAttribute('aria-expanded', String(open));
    hamburger.setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
    background.forEach(element => { element.inert = open; });
    if (!open || !animate || reducedMotion.matches) return;
    const ease = 'cubic-bezier(.23, 1, .32, 1)';
    drawer.animate([{ clipPath: 'inset(0 0 100%)' }, { clipPath: 'inset(0)' }], {
      duration: 360, easing: ease
    });
    drawer.querySelectorAll('a').forEach((link, index) => {
      link.animate([{ opacity: 0, transform: 'translateY(-12px)' }, { opacity: 1, transform: 'none' }], {
        duration: 270, delay: 50 + index * 36, fill: 'backwards', easing: ease
      });
    });
  }

  hamburger.addEventListener('click', event => setMenu(drawer.hidden, event.detail > 0));
  mobile.addEventListener('change', () => setMenu(false));
  window.addEventListener('pagehide', () => setMenu(false));
  document.addEventListener('click', event => {
    if (drawer.hidden || hamburger.contains(event.target)) return;
    if (!drawer.contains(event.target) || event.target.closest('a')) setMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !drawer.hidden) {
      setMenu(false);
      hamburger.focus();
    }
  });

  // One entrance per block. Content remains visible with scripting disabled.
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('revealed');
        observer.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -6% 0px' });
    document.querySelectorAll('.animar, .cta-section h2').forEach(element => observer.observe(element));
  }

  const hero = document.querySelector('.hero');
  if (hero) {
    const title = hero.querySelector('h1');
    title.setAttribute('aria-label', title.textContent.replace(/\s+/g, ' ').trim());
    title.querySelectorAll('.line > span').forEach((line, row) => {
      const letters = Array.from(line.textContent);
      line.setAttribute('aria-hidden', 'true');
      line.replaceChildren();
      letters.forEach((letter, column) => {
        const character = document.createElement('span');
        character.className = 'letter';
        character.textContent = letter;
        character.style.setProperty('--delay', (row * 115 + column * 18) + 'ms');
        line.append(character);
      });
    });

    // El arco puede cubrir el enlace anterior al volver con Mayús + Tab.
    hero.addEventListener('focusin', event => {
      if (event.target.matches(':focus-visible')) {
        hero.scrollIntoView({ block: 'end', behavior: 'instant' });
      }
    });

    const statement = document.querySelector('.statement');
    const words = statement.textContent.trim().split(/\s+/);
    statement.replaceChildren();
    words.forEach((word, i) => {
      const part = document.createElement('span');
      part.textContent = word;
      const start = 9 + 43 * i / words.length;
      part.style.setProperty('--start', start + '%');
      part.style.setProperty('--finish', start + 9 + '%');
      statement.append(part, ' ');
    });
  }

  // Preguntas frecuentes
  const faqItems = document.querySelectorAll('.faq-item');

  function expand(item, open) {
    item.classList.toggle('open', open);
    item.querySelector('.faq-question').setAttribute('aria-expanded', String(open));
    item.querySelector('.faq-answer').inert = !open;
  }

  faqItems.forEach(item => {
    expand(item, false);
    item.querySelector('.faq-question').addEventListener('click', () => {
      const wasOpen = item.classList.contains('open');
      const list = item.closest('.faq-list');
      list.querySelectorAll('.faq-item.open').forEach(other => expand(other, false));
      if (!wasOpen) expand(item, true);
    });
  });

  const faqSearch = document.getElementById('faq-search');
  if (faqSearch) {
    const groups = document.querySelectorAll('.faq-list');
    const noResults = document.querySelector('.faq-no-results');
    const normalize = value => value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    function filterQuestions() {
      const query = normalize(faqSearch.value);
      let found = 0;
      faqItems.forEach(item => {
        item.hidden = !normalize(item.textContent).includes(query);
        if (item.hidden) expand(item, false);
        else found++;
      });
      groups.forEach(group => {
        group.closest('section').hidden = !group.querySelector('.faq-item:not([hidden])');
      });
      noResults.classList.toggle('visible', found === 0);
    }

    faqSearch.addEventListener('input', filterQuestions);
    filterQuestions();
  }

  // Lista de documentos
  const checkboxes = document.querySelectorAll('.check-item input[type="checkbox"]');
  const progressFill = document.querySelector('.progress-fill');
  const counterEl = document.querySelector('.checklist-counter strong');

  if (checkboxes.length > 0) {
    const STORAGE_KEY = 'checklist-docs';

    function saveChecklist() {
      const state = {};
      checkboxes.forEach(function (cb) {
        if (cb.dataset.doc) state[cb.dataset.doc] = cb.checked;
      });
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    }

    function loadChecklist() {
      let state = {};
      try { state = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch (e) {}
      checkboxes.forEach(function (cb) {
        if (cb.dataset.doc && state?.[cb.dataset.doc] === true) {
          cb.checked = true;
          cb.closest('.check-item').classList.add('checked');
        }
      });
    }

    function updateProgress() {
      const total = checkboxes.length;
      const checked = Array.from(checkboxes).filter(function (cb) { return cb.checked; }).length;
      if (progressFill) {
        progressFill.style.transform = 'scaleX(' + checked / total + ')';
        const bar = progressFill.closest('.progress-bar');
        bar.setAttribute('aria-valuemax', total);
        bar.setAttribute('aria-valuenow', checked);
      }
      if (counterEl) counterEl.textContent = checked + ' de ' + total;
    }

    checkboxes.forEach(function (cb) {
      cb.addEventListener('change', function () {
        const item = cb.closest('.check-item');
        if (item) item.classList.toggle('checked', cb.checked);
        updateProgress();
        saveChecklist();
      });
    });

    loadChecklist();
    updateProgress();
  }

  // PRINT CHECKLIST
  const printBtn = document.querySelector('.btn-print');
  if (printBtn) {
    printBtn.addEventListener('click', function () { window.print(); });
  }

  // CONTACT FORM
  const form = document.getElementById('contact-form');
  if (form) {
    const submitBtn = form.querySelector('[type="submit"]');
    const msgSuccess = form.querySelector('.msg-success');
    const msgError = form.querySelector('.msg-error');

    function validate() {
      let ok = true;
      ['nombre', 'email', 'consulta', 'mensaje'].forEach(function (name) {
        const input = form.querySelector('[name="' + name + '"]');
        const errorEl = form.querySelector('[data-error="' + name + '"]');
        if (!input) return;
        const val = input.value.trim();
        let msg = '';
        if (!val) {
          msg = 'Este campo es obligatorio.';
        } else if (name === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
          msg = 'Ingrese un correo válido.';
        }
        if (errorEl) errorEl.textContent = msg;
        input.setAttribute('aria-invalid', String(Boolean(msg)));
        if (msg && ok) {
          input.focus();
          ok = false;
        }
      });
      return ok;
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (submitBtn.disabled) return;
      msgSuccess.classList.remove('visible');
      msgError.classList.remove('visible');
      if (!validate()) return;

      if (submitBtn) {
        submitBtn.disabled = true;
        const labelEl = submitBtn.querySelector('.btn-label');
        if (labelEl) labelEl.textContent = 'Enviando…';
      }

      fetch(form.action, {
        method: 'POST',
        body: new FormData(form),
        headers: { 'Accept': 'application/json' }
      }).then(async function (res) {
        if (!res.ok) throw new Error('server');
        const result = await res.json();
        if (String(result.success) !== 'true') throw new Error('rejected');
        msgSuccess.classList.add('visible');
        form.reset();
      }).catch(function () {
        if (msgError) msgError.classList.add('visible');
      }).finally(function () {
        if (submitBtn) {
          submitBtn.disabled = false;
          const labelEl = submitBtn.querySelector('.btn-label');
          if (labelEl) labelEl.textContent = 'Enviar consulta';
        }
      });
    });
  }

  // YEAR
  document.querySelectorAll('[data-anio]').forEach(function (el) {
    el.textContent = new Date().getFullYear();
  });

  // Orientador anónimo
  const container = document.getElementById('orientador-container');
  if (!container) return;

  const QUESTIONS = [
    {
      id: 'celebracion',
      title: '¿Su matrimonio se celebró por la Iglesia Católica?',
      help: 'Nos referimos a la ceremonia religiosa católica, en cualquier parroquia del mundo.',
      options: [
        { value: 'iglesia', label: 'Sí, nos casamos por la Iglesia Católica' },
        { value: 'civil', label: 'No, fue únicamente un matrimonio civil' },
        { value: 'nose', label: 'No estoy seguro/a (otra confesión, dispensa u otra situación)' }
      ]
    },
    {
      id: 'situacion',
      title: '¿Cuál es su situación civil actual?',
      help: 'El Tribunal generalmente requiere el divorcio civil firme antes de admitir la causa.',
      options: [
        { value: 'divorciado', label: 'Divorciado/a civilmente, con sentencia firme' },
        { value: 'tramite', label: 'El divorcio civil está en trámite' },
        { value: 'separado', label: 'Separado/a, sin trámite de divorcio todavía' }
      ]
    },
    {
      id: 'lugar',
      title: '¿Dónde se celebró el matrimonio?',
      help: 'Esto ayuda a determinar la competencia del Tribunal, aunque también cuenta el lugar donde residen las partes.',
      options: [
        { value: 'maracaibo', label: 'En la Arquidiócesis de Maracaibo' },
        { value: 'venezuela', label: 'En otra diócesis de Venezuela' },
        { value: 'exterior', label: 'Fuera de Venezuela' }
      ]
    },
    {
      id: 'otraparte',
      title: '¿Cree que la otra parte estaría dispuesta a participar en el proceso?',
      help: 'Su participación no es indispensable, pero cuando ambas partes están de acuerdo puede abrirse un proceso más breve.',
      options: [
        { value: 'si', label: 'Sí, creo que participaría o daría su acuerdo' },
        { value: 'no', label: 'No, o lo dudo mucho' },
        { value: 'nose', label: 'No lo sé / no tenemos contacto' }
      ]
    },
    {
      id: 'documentos',
      title: '¿Cuántos de los documentos básicos tiene ya reunidos?',
      help: 'Partida de bautismo, certificado de matrimonio canónico, sentencia de divorcio civil…',
      options: [
        { value: 'mayoria', label: 'La mayoría o todos' },
        { value: 'algunos', label: 'Algunos' },
        { value: 'ninguno', label: 'Ninguno todavía' }
      ]
    }
  ];

  const answers = {};
  let index = 0;

  function esc(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function revealStep(direction, event) {
    const title = container.querySelector('h2');
    title.focus({ preventScroll: true });
    const sectionTop = container.getBoundingClientRect().top;
    const header = document.querySelector('.site-header').offsetHeight;
    if (sectionTop < header || sectionTop > window.innerHeight * .42) {
      container.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    if (!event.detail || reducedMotion.matches) return;
    container.animate([
      { opacity: .35, transform: 'translateX(' + direction * 24 + 'px)' },
      { opacity: 1, transform: 'translateX(0)' }
    ], { duration: 250, easing: 'cubic-bezier(.23, 1, .32, 1)' });
  }

  function renderQuestion() {
    const q = QUESTIONS[index];
    const track = QUESTIONS.map((question, i) => {
      const state = i === index ? 'current' : i < index ? 'done' : '';
      return '<i class="' + state + '"></i>';
    }).join('');
    let html = '<div class="orientador-progress">Pregunta ' + (index + 1) + ' de ' + QUESTIONS.length;
    html += '<span class="question-track" aria-hidden="true">' + track + '</span></div>';
    html += '<h2 tabindex="-1">' + esc(q.title) + '</h2>';
    html += '<p class="orientador-help">' + esc(q.help) + '</p>';
    html += '<div class="orientador-options">';
    q.options.forEach(function (op) {
      const selected = answers[q.id]?.value === op.value ? ' current' : '';
      html += '<button type="button" class="orientador-option' + selected + '" data-value="' + esc(op.value) + '">' + esc(op.label) + '</button>';
    });
    html += '</div>';
    if (index > 0) {
      html += '<button type="button" class="orientador-back">← Volver a la pregunta anterior</button>';
    }
    container.innerHTML = html;

    container.querySelectorAll('.orientador-option').forEach(function (btn) {
      btn.addEventListener('click', function (event) {
        answers[q.id] = { value: btn.dataset.value, label: btn.textContent.trim() };
        index++;
        if (index < QUESTIONS.length) {
          renderQuestion();
        } else {
          renderResult();
        }
        revealStep(1, event);
      });
    });

    const backBtn = container.querySelector('.orientador-back');
    if (backBtn) {
      backBtn.addEventListener('click', function (event) {
        index--;
        renderQuestion();
        revealStep(-1, event);
      });
    }
  }

  function renderResult() {
    const blocks = [];

    // 1. Celebración
    if (answers.celebracion.value === 'iglesia') {
      blocks.push('<strong>Sobre su matrimonio:</strong> al haberse celebrado por la Iglesia Católica, su validez puede ser examinada por un tribunal eclesiástico. Su situación puede presentarse al Tribunal para su estudio.');
    } else if (answers.celebracion.value === 'civil') {
      blocks.push('<strong>Sobre su matrimonio:</strong> los matrimonios celebrados únicamente por lo civil tienen un tratamiento canónico distinto y, en muchos casos, su estudio resulta más sencillo que un proceso ordinario de nulidad. Es importante que exponga su caso en la entrevista preliminar.');
    } else {
      blocks.push('<strong>Sobre su matrimonio:</strong> su situación requiere un análisis particular (celebraciones de otras confesiones, dispensas u otras circunstancias tienen reglas propias). La entrevista preliminar permitirá aclarar si el Tribunal es competente.');
    }

    // 2. Situación civil
    if (answers.situacion.value === 'divorciado') {
      blocks.push('<strong>Sobre su situación civil:</strong> contar con la sentencia de divorcio firme le permite iniciar el proceso sin demoras por esta causa.');
    } else if (answers.situacion.value === 'tramite') {
      blocks.push('<strong>Sobre su situación civil:</strong> puede ir adelantando la consulta y la recolección de documentos, pero tenga presente que el Tribunal generalmente requiere la sentencia de divorcio civil firme antes de admitir la causa.');
    } else {
      blocks.push('<strong>Sobre su situación civil:</strong> el Tribunal generalmente requiere el divorcio civil previo, pues demuestra que la separación es definitiva. Le recomendamos consultar de todos modos: en la entrevista preliminar le orientarán sobre los pasos en su caso.');
    }

    // 3. Competencia territorial
    if (answers.lugar.value === 'maracaibo') {
      blocks.push('<strong>Sobre la competencia:</strong> al haberse celebrado el matrimonio en esta Arquidiócesis, nuestro Tribunal es competente para conocer la causa.');
    } else {
      blocks.push('<strong>Sobre la competencia:</strong> aunque el matrimonio se celebró en otro lugar, nuestro Tribunal puede ser competente, por ejemplo, si usted o la otra parte residen en esta Arquidiócesis. Este punto se confirmará en la entrevista preliminar.');
    }

    // 4. Otra parte
    if (answers.otraparte.value === 'si') {
      blocks.push('<strong>Sobre la otra parte:</strong> si ambas partes están de acuerdo y las pruebas resultan evidentes, podría evaluarse el <em>proceso brevior</em> ante el Obispo, que es considerablemente más rápido.');
    } else {
      blocks.push('<strong>Sobre la otra parte:</strong> su participación es deseable pero no indispensable. Si se niega o no responde, el proceso continúa con las pruebas disponibles.');
    }

    // 5. Documentos
    if (answers.documentos.value === 'mayoria') {
      blocks.push('<strong>Sobre los documentos:</strong> ya tiene buena parte del camino adelantado. Revise la <a href="proceso.html#titulo-documentos">lista de documentos requeridos</a> para confirmar que no le falte ninguno.');
    } else {
      blocks.push('<strong>Sobre los documentos:</strong> no se preocupe: no necesita tenerlos todos para la primera consulta. Puede usar nuestra <a href="proceso.html#titulo-documentos">lista de verificación</a> para reunirlos con calma.');
    }

    blocks.push('<strong>Siguiente paso:</strong> solicite una entrevista preliminar con el Vicario Judicial. Es gratuita, confidencial y sin compromiso. Si su causa puede proceder, él le designará el asesor que le acompañará durante el proceso.');

    const waMsg = encodeURIComponent(
      'Hola, completé el orientador de la web del Tribunal y deseo consultar sobre los próximos pasos.\n' +
      '- Matrimonio: ' + answers.celebracion.label + '\n' +
      '- Situación civil: ' + answers.situacion.label + '\n' +
      '- Lugar de celebración: ' + answers.lugar.label
    );

    let html = '<div class="orientador-progress">Orientación inicial</div>';
    html += '<h2 tabindex="-1">Esto es lo que podemos adelantarle</h2>';
    blocks.forEach(function (b) {
      html += '<div class="result-block">' + b + '</div>';
    });
    html += '<p class="share-note">Si elige WhatsApp, podrá revisar un mensaje con sus tres primeras respuestas antes de enviarlo.</p>';
    html += '<div class="orientador-actions">';
    html += '<a href="citas.html" class="btn btn-dark"><span class="btn-label">Elegir fecha y hora</span><span class="btn-arrow" aria-hidden="true"></span></a>';
    html += '<a href="https://wa.me/584143676212?text=' + waMsg + '" target="_blank" rel="noopener" class="btn btn-whatsapp"><span class="btn-label">Consultar por WhatsApp</span><span class="btn-arrow" aria-hidden="true"></span></a>';
    html += '<a href="contacto.html" class="btn btn-primary"><span class="btn-label">Escribir al Tribunal</span><span class="btn-arrow" aria-hidden="true"></span></a>';
    html += '<button type="button" class="orientador-restart">↺ Volver a empezar</button>';
    html += '</div>';
    container.innerHTML = html;

    container.querySelector('.orientador-restart').addEventListener('click', function (event) {
      index = 0;
      Object.keys(answers).forEach(function (k) { delete answers[k]; });
      renderQuestion();
      revealStep(-1, event);
    });
  }

  renderQuestion();
})();
