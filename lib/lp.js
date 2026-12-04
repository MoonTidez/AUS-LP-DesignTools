/* ============================================================================
   lib/lp.js — shared code for Launchpad design tools.
   Classic script (not a module). Everything hangs off one global, window.LP.
   Load lib/licences.js before this file if the page shows the Licences link.
   ========================================================================= */
(function (LP) {

LP.$ = id => document.getElementById(id);

/* Every tool, in the order the home page and masthead tabs show them.
   href is relative to the site root; pages pass their depth to toolNav. */
LP.TOOLS = [
  { href:'heatmap/', name:'Heatmap', kind:'Background', event:'IGNITE',
    blurb:'Thermal-map backgrounds — clouds, stars, ribbons, orbits and plumes — in four heat palettes. Exports print-ready 300 dpi PNGs.' }
];

/* Masthead: wordmark links home, crumb names the current tool, tabs list tools.
   root is the path back to the site root from this page ('' or '../'). */
LP.masthead = (root, current) => {
  const head = document.querySelector('.masthead');
  if (!head) return;
  head.innerHTML = '';
  const home = document.createElement('a');
  home.className = 'home'; home.href = root || './';
  home.setAttribute('aria-label', 'Launchpad Design Tools — home');
  const img = document.createElement('img');
  img.src = root + 'assets/logos/lp-wordmark-horizontal-white-tight.svg';
  img.alt = 'Launchpad';
  home.appendChild(img);
  head.appendChild(home);

  const arrow = document.createElement('span'); arrow.className = 'arrow'; arrow.textContent = '→';
  const crumb = document.createElement('span'); crumb.className = 'crumb'; crumb.textContent = 'Design Tools';
  head.append(arrow, crumb);

  const spacer = document.createElement('span'); spacer.className = 'spacer';
  head.appendChild(spacer);

  const nav = document.createElement('nav');
  nav.className = 'toolnav'; nav.setAttribute('aria-label', 'Tools');
  LP.TOOLS.forEach(t => {
    const a = document.createElement('a');
    a.href = root + t.href; a.textContent = t.name;
    if (t.href === current) a.setAttribute('aria-current', 'page');
    nav.appendChild(a);
  });
  head.appendChild(nav);
};

/* ---- controls ---------------------------------------------------------- */
LP.fillTrack = input => {
  const min = +input.min || 0, max = +input.max || 100;
  input.parentElement.style.setProperty('--fill', ((input.value - min) / (max - min) * 100) + '%');
};

/* Binds a range input + readout. onInput(value) fires on every change.
   Returns { set(v) } to move it programmatically without firing onInput. */
LP.slider = (id, fmt, onInput) => {
  const el = LP.$(id), out = LP.$(id + 'Out');
  const show = () => { LP.fillTrack(el); if (out) out.textContent = fmt(+el.value); };
  el.addEventListener('input', () => { show(); onInput(+el.value); });
  show();
  return { el, set(v) { el.value = v; show(); } };
};

/* Segmented control: buttons with data-v. Returns { set(v) }. */
LP.segment = (id, onPick) => {
  const root = LP.$(id);
  const btns = [...root.querySelectorAll('button')];
  const set = v => btns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  btns.forEach(b => b.addEventListener('click', () => { set(b.dataset.v); onPick(b.dataset.v); }));
  return { set };
};

LP.toggle = (id, onChange) => {
  const el = LP.$(id);
  el.addEventListener('click', () => {
    const on = el.getAttribute('aria-pressed') !== 'true';
    el.setAttribute('aria-pressed', String(on));
    onChange(on);
  });
  return { set(on) { el.setAttribute('aria-pressed', String(!!on)); } };
};

/* ---- export ------------------------------------------------------------ */
LP.download = (blob, filename) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};

/* ---- licences ---------------------------------------------------------- */
LP.initLicences = () => {
  const LICENCES = LP.LICENCES || {};
  const names = Object.keys(LICENCES);
  if (!names.length) return;
  const wrap = document.createElement('div');
  wrap.innerHTML =
    '<button class="lic-link" id="licOpen" type="button">Licences</button>' +
    '<div class="lic-overlay" id="licOverlay" hidden role="dialog" aria-modal="true" aria-labelledby="licTitle">' +
      '<div class="lic-panel">' +
        '<div class="lic-head"><span id="licTitle">Licences</span><span class="spacer"></span>' +
          '<button class="lic-close" id="licClose" type="button" aria-label="Close">&#10005;</button></div>' +
        '<div class="lic-tabs" id="licTabs" role="tablist"></div>' +
        '<pre class="lic-body" id="licBody" tabindex="0"></pre>' +
      '</div>' +
    '</div>';
  document.body.append(...wrap.children);
  const tabs = LP.$('licTabs'), body = LP.$('licBody'), overlay = LP.$('licOverlay');
  let active = names[0], lastFocus = null;
  names.forEach(n => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = n; b.setAttribute('role', 'tab');
    b.onclick = () => show(n);
    tabs.appendChild(b);
  });
  function show(n) {
    active = n;
    [...tabs.children].forEach(c => c.setAttribute('aria-selected', String(c.textContent === n)));
    body.textContent = LICENCES[n];
    body.scrollTop = 0;
  }
  LP.$('licOpen').onclick = () => {
    const a = document.activeElement;
    lastFocus = (a && a !== document.body) ? a : LP.$('licOpen');
    overlay.hidden = false; show(active); LP.$('licClose').focus();
  };
  const close = () => { overlay.hidden = true; if (lastFocus) lastFocus.focus(); };
  LP.$('licClose').onclick = close;
  overlay.onclick = e => { if (e.target === overlay) close(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !overlay.hidden) close(); });
};

})(window.LP = window.LP || {});
