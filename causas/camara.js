// Cámara de un solo disparo. El detector recibe miniaturas, nunca la
// transmisión. Los fotogramas de análisis no se guardan ni se envían.
(() => {
  'use strict';

  // Si el cambio de papel a fondo es muy gradual a lo largo de los cuatro
  // lados, esperar a que enfoque. No exigir que la hoja contenga texto.
  function blurred(points,{data,width:w,height:h}) {
    let sharp=0, measured=0;
    for (let i=0;i<4;i++) {
      const [x,y]=points[i], [u,v]=points[(i+1)%4];
      const dx=(u-x)*w, dy=(v-y)*h, length=Math.hypot(dx,dy);
      for (let j=1;j<=16;j++) {
        const px=x*w+dx*j/17, py=y*h+dy*j/17;
        if (Math.min(px,py,w-px,h-py)<6) continue;
        const light = offset => {
          const at=4*(Math.floor(py+offset*dx/length)*w+Math.floor(px-offset*dy/length));
          return (data[at]+2*data[at+1]+data[at+2])/4;
        };
        const contrast=Math.abs(light(5)-light(-5));
        if (contrast<22) continue;
        measured++;
        if (Math.abs(light(1)-light(-1))>contrast*.48) sharp++;
      }
    }
    return measured>=24 && sharp<measured*.35;
  }

  // No basta con dos detecciones separadas en el tiempo: la misma hoja
  // debe permanecer estable durante varias lecturas consecutivas.
  function followSheet() {
    let origin, last, start, previous, count;
    const drift = (points,ref) => Math.max(...points.map(([x,y],i) =>
      Math.hypot(x-ref[i][0],y-ref[i][1])));
    return function observe(points,now,pixels) {
      let hint = '';
      if (!points) hint = 'Muestre las cuatro esquinas';
      else {
        const area = points.reduce((s,[x,y],i) => {
          const [u,v] = points[(i+1)%4];
          return s+x*v-y*u;
        },0)/2;
        if (area<.25) hint = 'Acerque un poco el celular';
        else if (points.some(([x,y]) => Math.min(x,y,1-x,1-y)<.012)) hint = 'Deje espacio alrededor de la hoja';
        else if (pixels && blurred(points,pixels)) hint = 'Espere a que enfoque la cámara';
      }
      if (hint) {
        origin = null;
        return {hint,progress:0};
      }
      if (!origin || now-previous>600 || drift(points,last)>.018 || drift(points,origin)>.028) {
        origin = points;
        start = now;
        count = 0;
      }
      count++;
      last = points;
      previous = now;
      return {hint:'Mantenga el celular quieto',progress:Math.min(1,(now-start)/1050,(count-1)/4)};
    };
  }
  if (typeof module!=='undefined') {
    module.exports = followSheet;
    return;
  }

  window.createPageCamera = function createPageCamera(root,{capture,fail}) {
    root.insertAdjacentHTML('beforeend',`
      <dialog id="scan-live" aria-labelledby="scan-live-title" aria-describedby="scan-live-hint">
        <header>
          <button type="button" id="scan-cancel-live" autofocus>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>Cerrar
          </button>
          <h2 id="scan-live-title"></h2>
          <button type="button" id="scan-mode" aria-pressed="true" aria-label="Captura automática">Auto</button>
        </header>
        <div class="scan-finder">
          <video id="scan-video" aria-label="Vista de la cámara" autoplay playsinline muted></video>
          <svg id="scan-guide" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
            <path id="scan-shade" fill-rule="evenodd"/>
            <polygon id="scan-live-edge" vector-effect="non-scaling-stroke"/>
            <circle/><circle/><circle/><circle/>
          </svg>
        </div>
        <footer>
          <p role="status" id="scan-live-hint"></p>
          <button type="button" id="scan-shutter" aria-label="Capturar ahora" disabled>
            <svg viewBox="0 0 72 72" aria-hidden="true">
              <circle cx="36" cy="36" r="33" stroke="#718a80" stroke-width="3"/>
              <circle id="scan-progress" cx="36" cy="36" r="33" pathLength="100" stroke-dasharray="100"
                stroke-dashoffset="100" stroke-width="4" transform="rotate(-90 36 36)"/>
              <circle cx="36" cy="36" r="27" stroke="none" fill="currentColor"/>
            </svg>
          </button>
          <p id="scan-live-help"></p>
        </footer>
      </dialog>`);
    const el = name => root.querySelector('#scan-'+name);
    const dialog = el('live'), video = el('video'), guide = el('guide'), hint = el('live-hint');
    const shutter = el('shutter'), mode = el('mode'), dots = guide.querySelectorAll('circle');
    const sample = document.createElement('canvas');
    const ctx = sample.getContext('2d',{alpha:false,willReadFrequently:true});
    const unavailable = 'No se pudo abrir la cámara. Puede usar la cámara del teléfono o elegir una foto.';
    let active = null, automatic = true;

    function display(points,w,h) {
      guide.style.visibility = points ? 'visible' : 'hidden';
      if (!points) {
        el('live-edge').removeAttribute('points');
        return;
      }
      // El SVG y el vídeo usan el mismo rectángulo y ajuste "contain",
      // incluso al girar el teléfono o cuando hay bandas negras.
      guide.setAttribute('viewBox','0 0 '+w+' '+h);
      const coords = points.map(([x,y],i) => {
        dots[i].setAttribute('cx',x*w);
        dots[i].setAttribute('cy',y*h);
        dots[i].setAttribute('r',Math.max(w,h)*.009);
        return (x*w)+','+(y*h);
      });
      el('live-edge').setAttribute('points',coords.join(' '));
      el('shade').setAttribute('d','M0,0 H'+w+' V'+h+' H0 Z M'+coords.join(' L')+' Z');
    }

    function stop() {
      if (!active) return;
      const current = active;
      active = null;
      clearTimeout(current.timer);
      clearTimeout(current.timeout);
      current.stream?.getTracks().forEach(track => track.stop());
      video.pause();
      video.srcObject = null;
      sample.width = sample.height = 0;
      display(null);
      dialog.close();
    }

    function abort(current,message=unavailable) {
      if (active!==current) return;
      stop();
      fail(message);
    }

    function shoot(points) {
      const current = active;
      if (!current || shutter.disabled || video.readyState<2) return;
      const w = video.videoWidth, h = video.videoHeight;
      if (!w || !h) return;
      const frame = document.createElement('canvas');
      const scale = Math.min(1,2600/Math.max(w,h));
      frame.width = Math.round(w*scale);
      frame.height = Math.round(h*scale);
      try {
        frame.getContext('2d',{alpha:false}).drawImage(video,0,0,frame.width,frame.height);
      } catch {
        abort(current);
        return;
      }
      stop();
      capture(frame,points);
    }

    function readFrame(current) {
      if (active!==current) return;
      const w = video.videoWidth, h = video.videoHeight;
      if (w && h && video.readyState>=2 && !video.paused) {
        clearTimeout(current.timeout);
        shutter.disabled = false;
        const scale = Math.min(1,400/Math.max(w,h));
        const sw = Math.round(w*scale), sh = Math.round(h*scale);
        if (sample.width!==sw || sample.height!==sh) {
          sample.width = sw;
          sample.height = sh;
          current.observe = followSheet();
        }
        let points,pixels;
        try {
          ctx.drawImage(video,0,0,sw,sh);
          pixels = ctx.getImageData(0,0,sw,sh);
          points = window.detectPage(pixels);
        } catch {
          points = null;
        }
        display(points,w,h);
        const state = current.observe(points,performance.now(),pixels);
        const text = automatic ? state.hint : points ? 'Hoja detectada' : 'Encuadre la hoja';
        if (hint.textContent!==text) hint.textContent = text;
        el('progress').setAttribute('stroke-dashoffset',automatic ? 100*(1-state.progress) : 100);
        if (automatic && state.progress===1) return shoot(points);
      } else {
        shutter.disabled = true;
        current.observe = followSheet();
        display(null);
      }
      current.timer = setTimeout(() => readFrame(current),130);
    }

    function updateMode() {
      mode.textContent = automatic ? 'Auto' : 'Manual';
      mode.setAttribute('aria-pressed',String(automatic));
      el('live-help').textContent = automatic ? 'Captura automática o toque el botón' : 'Toque el botón para capturar';
      el('progress').setAttribute('stroke-dashoffset',100);
      active.observe = followSheet();
    }
    mode.onclick = () => {
      automatic = !automatic;
      updateMode();
    };
    el('cancel-live').onclick = stop;
    dialog.oncancel = event => { event.preventDefault(); stop(); };
    shutter.onclick = () => shoot(null);
    function onVisibilityChange() {
      if (document.hidden && active?.stream) stop();
    }
    document.addEventListener('visibilitychange',onVisibilityChange);

    async function open(number) {
      if (active) return;
      const current = active = {};
      shutter.disabled = true;
      el('live-title').textContent = 'Página '+number;
      hint.textContent = 'Abriendo la cámara…';
      updateMode();
      display(null);
      dialog.showModal();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:2560},height:{ideal:1920}}
        });
        // Un permiso puede llegar cuando ya se cerró el visor.
        if (current!==active) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        current.stream = stream;
        if (document.hidden) return stop();
        stream.getVideoTracks()[0].onended = () => abort(current);
        current.timeout = setTimeout(() => abort(current),9000);
        video.muted = true;
        video.srcObject = stream;
        await video.play();
        readFrame(current);
      } catch (reason) {
        abort(current,reason.name==='NotAllowedError' ?
          'No se autorizó el acceso a la cámara. Use la cámara del teléfono o elija una foto de la galería.' : unavailable);
      }
    }
    return {
      open,
      destroy() {
        document.removeEventListener('visibilitychange',onVisibilityChange);
        stop();
      }
    };
  };
})();
