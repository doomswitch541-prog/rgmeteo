(function () {
  const items = new Map();
  let box = null, lastH = 0;
  function ensure() {
    if (box) return box;
    box = document.createElement('div');
    box.id = 'notices'; box.hidden = true;
    box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite');
    const bar = document.querySelector('.topbar');
    bar.parentNode.insertBefore(box, bar.nextSibling);
    return box;
  }
  function render() {
    const b = ensure();
    b.textContent = '';
    for (const it of items.values()) {
      const row = document.createElement('div');
      row.className = 'notice ' + it.kind;
      const t = document.createElement('span');
      t.textContent = it.text;
      row.appendChild(t);
      if (it.retry) {
        const btn = document.createElement('button');
        btn.className = 'ctl'; btn.textContent = 'Try again';
        btn.onclick = () => { btn.disabled = true; btn.textContent = 'Trying…'; it.retry(); };
        row.appendChild(btn);
      }
      b.appendChild(row);
    }
    b.hidden = items.size === 0;
    const h = b.offsetHeight;
    if (h !== lastH) { lastH = h; window.dispatchEvent(new Event('resize')); }
  }
  window.rgNotices = {
    set(key, { text, kind = 'bad', retry = null }) {
      const was = items.get(key);
      if (was && was.text === text && was.kind === kind && !was.retry && !retry) return;
      items.set(key, { text, kind, retry });
      render();
    },
    clear(key) { if (items.delete(key)) render(); },
    has(key) { return items.has(key); },
  };
  window.rgJSON = async function rgJSON(url, what) {
    let r;
    const local = url.startsWith('/');
    try { r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }); }
    catch (_) {
      throw new Error(local ? "rgmeteo's own server isn't answering." : `${what} couldn't be reached from this device.`);
    }
    let body = null;
    try { body = await r.json(); } catch (_) {  }
    if (r.ok && body !== null) return body;
    const err = new Error(
      body && body.notFetching ? body.notFetching.reason
        : local && (r.status === 502 || r.status === 504) ? "rgmeteo's own server isn't running."
        : r.ok ? `${what} sent something that isn't data.`
        : `${what} answered with error ${r.status}.`);
    if (body && body.notFetching) err.miss = body.notFetching;
    throw err;
  };
})();
