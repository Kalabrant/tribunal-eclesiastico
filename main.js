/* ============================================================
   TRIBUNAL ECLESIÁSTICO METROPOLITANO DE MARACAIBO
   main.js — All JavaScript
   ============================================================ */

(function () {
  'use strict';

  /* ----------------------------------------------------------
     1. HEADER SCROLL
  ---------------------------------------------------------- */
  const header = document.getElementById('site-header');
  if (header) {
    function onScroll() {
      header.classList.toggle('scrolled', window.scrollY > 20);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ----------------------------------------------------------
     2. MOBILE MENU
  ---------------------------------------------------------- */
  const hamburger = document.querySelector('.btn-hamburger');
  const drawer = document.getElementById('nav-drawer');
  if (hamburger && drawer) {
    function openMenu() {
      drawer.removeAttribute('hidden');
      hamburger.setAttribute('aria-expanded', 'true');
    }
    function closeMenu() {
      drawer.setAttribute('hidden', '');
      hamburger.setAttribute('aria-expanded', 'false');
    }
    hamburger.addEventListener('click', function () {
      const isOpen = hamburger.getAttribute('aria-expanded') === 'true';
      if (isOpen) closeMenu(); else openMenu();
    });
    // Close on nav link click
    drawer.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', closeMenu);
    });
    // Close on Escape
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeMenu();
    });
    // Close on click outside
    document.addEventListener('click', function (e) {
      if (!drawer.hasAttribute('hidden') && !drawer.contains(e.target) && e.target !== hamburger && !hamburger.contains(e.target)) {
        closeMenu();
      }
    });
  }

  /* ----------------------------------------------------------
     3. INTERSECTION OBSERVER — SCROLL REVEALS
  ---------------------------------------------------------- */
  if ('IntersectionObserver' in window) {
    const items = document.querySelectorAll('.animar');
    const observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          const el = entry.target;
          // Stagger children if container
          const siblings = el.parentElement.querySelectorAll('.animar');
          let idx = 0;
          siblings.forEach(function (s, i) { if (s === el) idx = i; });
          el.style.transitionDelay = (idx * 80) + 'ms';
          el.classList.add('visible');
          observer.unobserve(el);
        }
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -50px 0px' });
    items.forEach(function (el) { observer.observe(el); });
  } else {
    // Fallback: show all
    document.querySelectorAll('.animar').forEach(function (el) {
      el.classList.add('visible');
    });
  }

  /* ----------------------------------------------------------
     4. FAQ ACCORDION
  ---------------------------------------------------------- */
  const faqItems = document.querySelectorAll('.faq-item');
  faqItems.forEach(function (item) {
    const btn = item.querySelector('.faq-question');
    const answer = item.querySelector('.faq-answer');
    if (!btn || !answer) return;

    btn.addEventListener('click', function () {
      const isOpen = item.classList.contains('open');
      // Close all in same group
      const group = item.closest('.faq-list') || item.parentElement;
      group.querySelectorAll('.faq-item.open').forEach(function (openItem) {
        if (openItem !== item) {
          openItem.classList.remove('open');
          openItem.querySelector('.faq-question').setAttribute('aria-expanded', 'false');
          openItem.querySelector('.faq-answer').style.maxHeight = '0';
        }
      });
      if (isOpen) {
        item.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
        answer.style.maxHeight = '0';
      } else {
        item.classList.add('open');
        btn.setAttribute('aria-expanded', 'true');
        answer.style.maxHeight = answer.scrollHeight + 'px';
      }
    });
  });

  /* ----------------------------------------------------------
     5. FAQ SEARCH
  ---------------------------------------------------------- */
  const faqSearch = document.getElementById('faq-search');
  const noResults = document.querySelector('.faq-no-results');
  if (faqSearch) {
    faqSearch.addEventListener('input', function () {
      const q = faqSearch.value.trim().toLowerCase();
      let found = 0;
      faqItems.forEach(function (item) {
        const text = item.textContent.toLowerCase();
        const show = !q || text.includes(q);
        if (show) {
          item.removeAttribute('hidden');
          found++;
        } else {
          item.setAttribute('hidden', '');
          // close if hidden
          item.classList.remove('open');
          const a = item.querySelector('.faq-answer');
          if (a) a.style.maxHeight = '0';
        }
      });
      if (noResults) noResults.classList.toggle('visible', found === 0 && q.length > 0);
    });
  }

  /* ----------------------------------------------------------
     6. DOCUMENT CHECKLIST (proceso.html)
  ---------------------------------------------------------- */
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
        if (cb.dataset.doc && state[cb.dataset.doc]) {
          cb.checked = true;
          cb.closest('.check-item').classList.add('checked');
        }
      });
    }

    function updateProgress() {
      const total = checkboxes.length;
      const checked = Array.from(checkboxes).filter(function (cb) { return cb.checked; }).length;
      if (progressFill) progressFill.style.width = (checked / total * 100) + '%';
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

  /* ----------------------------------------------------------
     7. PRINT CHECKLIST
  ---------------------------------------------------------- */
  const printBtn = document.querySelector('.btn-print');
  if (printBtn) {
    printBtn.addEventListener('click', function () { window.print(); });
  }

  /* ----------------------------------------------------------
     8. CONTACT FORM
  ---------------------------------------------------------- */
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
        if (msg) ok = false;
      });
      return ok;
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!validate()) return;

      if (submitBtn) {
        submitBtn.disabled = true;
        const labelEl = submitBtn.querySelector('.btn-label');
        if (labelEl) labelEl.textContent = 'Enviando…';
      }
      if (msgSuccess) msgSuccess.classList.remove('visible');
      if (msgError) msgError.classList.remove('visible');

      fetch(form.action, {
        method: 'POST',
        body: new FormData(form),
        headers: { 'Accept': 'application/json' }
      }).then(function (res) {
        if (res.ok) {
          if (msgSuccess) msgSuccess.classList.add('visible');
          form.reset();
        } else {
          throw new Error('server');
        }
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

  /* ----------------------------------------------------------
     9. YEAR
  ---------------------------------------------------------- */
  document.querySelectorAll('[data-anio]').forEach(function (el) {
    el.textContent = new Date().getFullYear();
  });

  /* ----------------------------------------------------------
     10. ACTIVE NAV LINK
  ---------------------------------------------------------- */
  const path = window.location.pathname;
  const filename = path.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav-main a:not(.btn), .nav-drawer a:not(.btn)').forEach(function (a) {
    const href = a.getAttribute('href') || '';
    if (href === filename || (filename === '' && href === 'index.html')) {
      a.classList.add('active');
    }
  });

})();


/* ============================================================
   ORIENTADOR INTERACTIVO (orientador.html)
   Runs only when #orientador-container exists.
   All data stays in browser — nothing is sent.
============================================================ */
(function () {
  'use strict';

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

  function renderQuestion() {
    const q = QUESTIONS[index];
    let html = '<div class="orientador-progress">Pregunta ' + (index + 1) + ' de ' + QUESTIONS.length + '</div>';
    html += '<h3>' + esc(q.title) + '</h3>';
    html += '<p class="orientador-help">' + esc(q.help) + '</p>';
    html += '<div class="orientador-options">';
    q.options.forEach(function (op) {
      html += '<button type="button" class="orientador-option" data-value="' + esc(op.value) + '">' + esc(op.label) + '</button>';
    });
    html += '</div>';
    if (index > 0) {
      html += '<button type="button" class="orientador-back">← Volver a la pregunta anterior</button>';
    }
    container.innerHTML = html;

    container.querySelectorAll('.orientador-option').forEach(function (btn) {
      btn.addEventListener('click', function () {
        answers[q.id] = { value: btn.dataset.value, label: btn.textContent.trim() };
        index++;
        if (index < QUESTIONS.length) {
          renderQuestion();
        } else {
          renderResult();
        }
        container.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    });

    const backBtn = container.querySelector('.orientador-back');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        index--;
        renderQuestion();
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
      blocks.push('<strong>Sobre los documentos:</strong> ya tiene buena parte del camino adelantado. Revise la <a href="proceso.html">lista de documentos requeridos</a> para confirmar que no le falte ninguno.');
    } else {
      blocks.push('<strong>Sobre los documentos:</strong> no se preocupe: no necesita tenerlos todos para la primera consulta. Puede usar nuestra <a href="proceso.html">lista de verificación</a> para reunirlos con calma.');
    }

    blocks.push('<strong>Siguiente paso:</strong> solicite una entrevista preliminar con el Vicario Judicial. Es gratuita, confidencial y sin compromiso. Si su causa puede proceder, él le designará el asesor que le acompañará durante el proceso.');

    const waMsg = encodeURIComponent(
      'Hola, completé el orientador de la web del Tribunal y deseo solicitar una entrevista preliminar con el Vicario Judicial.\n' +
      '- Matrimonio: ' + answers.celebracion.label + '\n' +
      '- Situación civil: ' + answers.situacion.label + '\n' +
      '- Lugar de celebración: ' + answers.lugar.label
    );

    let html = '<div class="orientador-progress">Orientación inicial</div>';
    html += '<h3>Esto es lo que podemos adelantarle</h3>';
    blocks.forEach(function (b) {
      html += '<div class="result-block">' + b + '</div>';
    });
    html += '<div class="orientador-actions">';
    html += '<a href="https://wa.me/584143676212?text=' + waMsg + '" target="_blank" rel="noopener" class="btn btn-whatsapp"><span class="btn-label">Solicitar entrevista por WhatsApp</span><span class="btn-arrow" aria-hidden="true">→</span></a>';
    html += '<a href="contacto.html" class="btn btn-primary"><span class="btn-label">Escribir al Tribunal</span><span class="btn-arrow" aria-hidden="true">→</span></a>';
    html += '<button type="button" class="orientador-restart">↺ Volver a empezar</button>';
    html += '</div>';
    container.innerHTML = html;

    container.querySelector('.orientador-restart').addEventListener('click', function () {
      index = 0;
      Object.keys(answers).forEach(function (k) { delete answers[k]; });
      renderQuestion();
    });
  }

  renderQuestion();
})();
