/* IXIA Online — site.js */

// ── REVENUE CALCULATOR ─────────────────────────────────────────
// calculator output follows the page language (digit groups, decimal mark, unit)
const CALC = {
  ru: { money: n => '$' + Math.round(n).toLocaleString('ru-RU'), deals: n => n.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' сделок/мес' },
  fr: { money: n => Math.round(n).toLocaleString('fr-CA') + ' $', deals: n => n.toLocaleString('fr-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' contrats/mois' },
  en: { money: n => '$' + Math.round(n).toLocaleString('en-US'), deals: n => n.toFixed(1) + ' deals/mo' }
}[(document.documentElement.lang || 'en').slice(0, 2)];
const calcText = CALC || { money: n => '$' + Math.round(n).toLocaleString('en-US'), deals: n => n.toFixed(1) + ' deals/mo' };

document.querySelectorAll('[data-revenue-calculator]').forEach(calc => {
  const f = {
    leads:     calc.querySelector('[name="leads"]'),
    closeRate: calc.querySelector('[name="closeRate"]'),
    avgDeal:   calc.querySelector('[name="avgDeal"]'),
    leak:      calc.querySelector('[name="leak"]')
  };
  const out = {
    monthly:  calc.querySelector('[data-result="monthly"]'),
    annual:   calc.querySelector('[data-result="annual"]'),
    rescued:  calc.querySelector('[data-result="rescued"]')
  };
  if (!f.leads || !f.closeRate || !f.avgDeal || !f.leak) return;

  function update() {
    const leads     = Math.max(0, Number(f.leads.value)     || 0);
    const closeRate = Math.max(0, Number(f.closeRate.value) || 0) / 100;
    const avgDeal   = Math.max(0, Number(f.avgDeal.value)   || 0);
    const leak      = Math.max(0, Number(f.leak.value)      || 0) / 100;
    const monthly   = leads * closeRate * avgDeal * leak;
    const annual    = monthly * 12;
    const rescued   = leads * closeRate * leak;
    if (out.monthly) out.monthly.textContent = calcText.money(monthly);
    if (out.annual)  out.annual.textContent  = calcText.money(annual);
    if (out.rescued) out.rescued.textContent = calcText.deals(rescued);
  }

  Object.values(f).forEach(el => el.addEventListener('input', update));
  update();
});

// ── FORM SUBMISSION ────────────────────────────────────────────
// Forms POST JSON to /api/lead (Cloudflare Worker "ixia-lead"), which emails the lead.
const FORM_LANG = (document.documentElement.lang || 'en').slice(0, 2);
const FORM_MSG = {
  en: { req: 'Please fill in the required fields.', sending: 'Sending…', sent: 'Sent ✓',
        ok: 'Your brief is in. We reply within 1 business day — usually same day.',
        err: 'Something went wrong. Please try again or email m@mmix.ua directly.' },
  fr: { req: 'Veuillez remplir les champs obligatoires.', sending: 'Envoi…', sent: 'Envoyé ✓',
        ok: 'Votre demande est reçue. Nous répondons sous 1 jour ouvrable, souvent le jour même.',
        err: 'Une erreur est survenue. Réessayez ou écrivez directement à m@mmix.ua.' },
  ru: { req: 'Заполните обязательные поля.', sending: 'Отправляем…', sent: 'Отправлено ✓',
        ok: 'Заявка получена. Ответим в течение 1 рабочего дня, обычно в тот же день.',
        err: 'Что-то пошло не так. Попробуйте ещё раз или напишите на m@mmix.ua.' }
}[FORM_LANG] || null;
const FM = FORM_MSG || {
  req: 'Please fill in the required fields.', sending: 'Sending…', sent: 'Sent ✓',
  ok: 'Your brief is in. We reply within 1 business day — usually same day.',
  err: 'Something went wrong. Please try again or email m@mmix.ua directly.' };
const FORM_LOADED_AT = Date.now();

document.querySelectorAll('[data-mail-form]').forEach(form => {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn) return;

  let statusEl = form.querySelector('.form-status');
  if (!statusEl) {
    statusEl = document.createElement('div');
    statusEl.className = 'form-status';
    btn.closest('.stack-actions')?.after(statusEl)
       || form.appendChild(statusEl);
  }

  function setStatus(type, msg) {
    statusEl.className = 'form-status ' + type;
    statusEl.textContent = msg;
  }

  // Live validation: clear error on input
  form.querySelectorAll('[required]').forEach(input => {
    input.addEventListener('input', () => {
      input.closest('.field')?.classList.remove('field-error');
    });
    input.addEventListener('blur', () => {
      if (!input.value.trim()) input.closest('.field')?.classList.add('field-error');
      else input.closest('.field')?.classList.remove('field-error');
    });
  });

  let started = false;
  form.addEventListener('focusin', () => {
    if (started) return;
    started = true;
    if (typeof window.gtag === 'function') {
      window.gtag('event', 'form_start', { form_name: form.querySelector('[name="subject"]')?.value || 'IXIA Inquiry' });
    }
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();

    // Validate required fields
    let valid = true;
    let firstBad = null;
    form.querySelectorAll('[required]').forEach(input => {
      const empty = !input.value.trim();
      input.closest('.field')?.classList.toggle('field-error', empty);
      if (empty) { valid = false; firstBad = firstBad || input; }
    });
    if (!valid) {
      firstBad?.focus();
      setStatus('error', FM.req);
      return;
    }

    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = FM.sending;
    statusEl.className = 'form-status';

    const data = new FormData(form);
    const endpoint = form.getAttribute('data-action') || '/api/lead';
    const formName = data.get('subject') || 'IXIA Inquiry';

    try {
      const body = {};
      data.forEach((v, k) => { body[k] = typeof v === 'string' ? v : ''; });
      body._ts = String(FORM_LOADED_AT);
      body.page = location.pathname;
      body.lang = FORM_LANG;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      form.reset();
      btn.textContent = FM.sent;
      setStatus('success', FM.ok);
      const go = () => {
        const prefix = (FORM_LANG === 'fr' || FORM_LANG === 'ru') ? '/' + FORM_LANG : '';
        window.location.href = prefix + '/thank-you/';
      };
      if (typeof window.gtag === 'function') {
        let done = false;
        const once = () => { if (!done) { done = true; setTimeout(go, 1200); } };
        window.gtag('event', 'generate_lead', {
          form_name: formName, page_path: location.pathname, language: FORM_LANG,
          event_callback: once, event_timeout: 1500
        });
        setTimeout(once, 1600);
      } else {
        setTimeout(go, 1800);
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = originalText;
      setStatus('error', FM.err);
    }
  });
});

function labelize(key) {
  return key.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// ── NAV ────────────────────────────────────────────────────────
(function () {
  const header    = document.querySelector('.site-header');
  const toggle    = document.querySelector('.nav-toggle');
  const navLinks  = document.querySelector('.nav-links');

  // Scroll shadow
  if (header) {
    const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // Compact menu whenever the full menu does not fit the header row
  const row = document.querySelector('.nav-row');
  const root = document.documentElement;
  if (row && toggle && navLinks) {
    const fit = () => {
      if (window.innerWidth <= 640) { root.classList.remove('nav-compact'); return; }
      root.classList.remove('nav-compact');
      navLinks.classList.remove('open');
      if (row.scrollWidth > row.clientWidth + 1) root.classList.add('nav-compact');
    };
    fit();
    let t; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(fit, 120); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  }

  // Mobile toggle
  if (toggle && navLinks) {
    toggle.addEventListener('click', () => {
      const open = navLinks.classList.toggle('open');
      toggle.setAttribute('aria-expanded', open);
    });
    document.addEventListener('click', e => {
      if (!header?.contains(e.target)) {
        navLinks.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        navLinks.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
      }
    });
  }
})();

// ── LIVE INTAKE MONITOR ────────────────────────────────────────
(function () {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ── COUNT-UP (monitor-foot .mf-num + hero stat numbers) ──────
  (function () {
    const nums = document.querySelectorAll('.mf-num');
    if (!nums.length) return;

    function run(el) {
      const raw = el.textContent.trim();
      const m = raw.match(/^([^\d-]*)(-?\d+)(.*)$/);
      if (!m) return;
      const prefix = m[1], target = parseInt(m[2], 10), suffix = m[3];
      if (reduce || !window.requestAnimationFrame) {
        el.textContent = prefix + target + suffix;
        return;
      }
      const duration = 1100;
      const start = performance.now();
      const easeOut = t => 1 - Math.pow(1 - t, 3);
      function tick(now) {
        const t = Math.min(1, (now - start) / duration);
        const val = Math.round(target * easeOut(t));
        el.textContent = prefix + val + suffix;
        if (t < 1) requestAnimationFrame(tick);
        else el.textContent = prefix + target + suffix;
      }
      requestAnimationFrame(tick);
    }

    if (!window.IntersectionObserver) { nums.forEach(run); return; }
    const io = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (en.isIntersecting) { run(en.target); io.unobserve(en.target); }
      });
    }, { threshold: 0.5 });
    nums.forEach(el => io.observe(el));
  })();

  // ── ANIMATE THE FEED ─────────────────────────────────────────
  if (reduce) return;
  const feed = document.querySelector('.hero .feed');
  if (!feed) return;

  const MAX_ROWS = 5;
  const INTERVAL = 4500;

  // Inline icons reused from the existing markup, keyed per channel.
  const ICONS = {
    'Website form': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 6 12 13 2 6"/><rect x="2" y="4" width="20" height="16" rx="2"/></svg>',
    'Missed call':  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15.05 5A5 5 0 0 1 19 8.95M15.05 1A9 9 0 0 1 23 8.94m-1 7.98v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3.07-8.67A2 2 0 0 1 3.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L7.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z"/></svg>',
    'Live chat':    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    'Inbox enquiry':'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16v16H4z"/><path d="M4 4 12 12 20 4"/></svg>'
  };

  // Fixed rotating pool — reuses ONLY channel labels, status pills, and
  // sub-text fragments already present in the hand-authored markup, so no
  // new visible English copy is introduced (no i18n key needed).
  const POOL = [
    { ch: 'Website form',  sub: '09:41 · qualified lead',       pill: 'pill-go',   status: 'Replied 38s' },
    { ch: 'Live chat',     sub: '10:06 · pricing question',     pill: 'pill-go',   status: 'Captured' },
    { ch: 'Inbox enquiry', sub: 'Fri 16:47 · no follow-up',     pill: 'pill-go',   status: 'Captured' },
    { ch: 'Missed call',   sub: 'after hours · unrecovered',    pill: 'pill-leak', status: 'Leaking' },
    { ch: 'Website form',  sub: '10:06 · pricing question',     pill: 'pill-go',   status: 'Replied 38s' },
    { ch: 'Missed call',   sub: '17:52 · after hours',          pill: 'pill-leak', status: 'Leaking' }
  ];

  let idx = 0;
  const ORIG = [...feed.querySelectorAll('.feed-row')].map(r => r.cloneNode(true));

  function buildRow(item) {
    const row = document.createElement('div');
    row.className = 'feed-row feed-row--in';

    const icon = document.createElement('span');
    icon.className = 'feed-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = ICONS[item.ch] || ICONS['Website form'];

    const main = document.createElement('span');
    main.className = 'feed-main';
    const ch = document.createElement('span');
    ch.className = 'feed-ch';
    ch.textContent = item.ch;
    const sub = document.createElement('span');
    sub.className = 'feed-sub';
    sub.textContent = item.sub;
    main.appendChild(ch);
    main.appendChild(sub);

    const pill = document.createElement('span');
    pill.className = 'pill ' + item.pill;
    pill.textContent = item.status;

    row.appendChild(icon);
    row.appendChild(main);
    row.appendChild(pill);
    return row;
  }

  // WCAG 2.2.2: the rotation pauses while the pointer or keyboard focus is on the feed
  let paused = false;
  const panel = feed.closest('.hero-panel') || feed;
  panel.addEventListener('mouseenter', () => { paused = true; });
  panel.addEventListener('mouseleave', () => { paused = false; });
  panel.addEventListener('focusin', () => { paused = true; });
  panel.addEventListener('focusout', () => { paused = false; });

  function step() {
    if (document.hidden || paused) return;
    // Rotate clones of the page's own (already translated) rows so FR/RU
    // pages never show English rows; POOL is the fallback.
    let row;
    if (ORIG.length) {
      row = ORIG[idx % ORIG.length].cloneNode(true);
      row.classList.add('feed-row--in');
    } else {
      row = buildRow(POOL[idx % POOL.length]);
    }
    idx += 1;
    feed.insertBefore(row, feed.firstChild);

    // drop the flash class after the entrance so it can re-trigger next time
    setTimeout(() => row.classList.remove('feed-row--in'), 700);

    while (feed.children.length > MAX_ROWS) {
      feed.removeChild(feed.lastChild);
    }
  }

  setInterval(step, INTERVAL);
})();

// ── FADE-UP ANIMATIONS (staggered by sibling order) ────────────
(function () {
  const els = document.querySelectorAll('.fade-up');
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!els.length || reduce || !window.IntersectionObserver) {
    els.forEach(el => el.classList.add('visible'));
    return;
  }
  const io = new IntersectionObserver(entries => {
    let k = 0;
    entries.forEach(en => {
      if (en.isIntersecting) {
        // stagger only among cards that come into view together (polish 06.12: on a phone the
        // 7th stacked card used to wait 540 ms after it was already on screen)
        en.target.style.transitionDelay = (k++ * 90) + 'ms';
        en.target.classList.add('visible');
        io.unobserve(en.target);
      }
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
  els.forEach(el => io.observe(el));
})();
