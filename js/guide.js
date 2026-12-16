/* rgmeteo — the guide page's one live part: which runs are on the page this minute, when they're
 * from and how far they reach. Everything else on that page is plain HTML. */
(function () {
  for (const e of document.querySelectorAll('[data-door]')) e.hidden = e.dataset.door !== RG_API.door;
  const badge = document.getElementById('copyBadge'); if (badge) badge.hidden = RG_API.door !== 'local';
  document.addEventListener('touchstart', () => {}, { passive: true });   // an iPhone only shows a button's pressed look when the page listens for touches
  const HOUR = 3600e3, box = document.getElementById('runs');
  const when = (ms, zone) => new Date(ms).toLocaleString('en-US', Object.assign({ timeZone: 'America/Chicago', weekday: 'short', hour: 'numeric' },
    new Date(ms).getUTCMinutes() ? { minute: '2-digit' } : {}, zone ? { timeZoneName: 'short' } : {})).replace(',', '');
  const ago = (ms) => { const m = Math.max(0, Math.round((Date.now() - ms) / 60e3)); return m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  // One run to a row: its name, when it's from, how far it goes, and a thin line with now marked on it.
  function row(name, run, reach, more) {
    const d = el('div'), dd = el('dd'), say = el('div', 'runs-say');
    d.append(el('dt', '', name), dd);
    if (!run) { dd.append(el('b', 'off', 'not on the page')); if (more) { say.append(el('span', '', more)); dd.append(say); } return d; }
    const end = run + reach * HOUR, now = Date.now(), bar = el('i', 'runs-bar');
    say.append(el('span', '', end > now ? `goes to ${when(end, true)}` : `ended ${when(end, true)}`));
    if (more) say.append(el('span', '', more));
    bar.style.setProperty('--at', (Math.max(0, Math.min(1, (now - run) / (end - run))) * 100).toFixed(1) + '%');
    dd.append(el('b', '', `${when(run)} run`), say, bar);
    return d;
  }
  RG_API.runs().then((r) => {
    const t = (iso) => (iso ? Date.parse(iso) : 0);
    box.replaceChildren(
      row('GFS wind', t(r.gfs), 120, r.made ? `put up ${ago(t(r.made))}` : ''),
      row('Euro wind', t(r.euro), 144, ''),
      row('Radar forecast', t(r.hrrr), 18, ''));
  }).catch((e) => { box.replaceChildren(row('GFS wind', 0, 0, e.message)); });
})();
