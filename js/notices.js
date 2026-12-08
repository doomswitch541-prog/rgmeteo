/* rgmeteo — the notice strip under the top bar. One line per thing that isn't fetching, in
 * plain words, with a Try again button where trying again makes sense. Nothing on the page
 * is allowed to fail quietly: a missing layer either draws real data or shows up here.
 *
 *   rgNotices.set(key, { text, kind, retry })   kind: 'bad' (default) | 'info'
 *   rgNotices.clear(key)
 *   rgJSON(url, what)   fetch + parse; throws an Error whose message is plain words, and
 *                       carries the server's `notFetching` object as err.miss when there is one
 */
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
    const h = b.offsetHeight;                       // the strip takes real room, so the globe re-fits under it
    if (h !== lastH) { lastH = h; window.dispatchEvent(new Event('resize')); }
  }
  window.rgNotices = {
    set(key, { text, kind = 'bad', retry = null }) {
      const was = items.get(key);
      // Same words with a retry still pending would leave the button stuck on "Trying…", so redraw those.
      if (was && was.text === text && was.kind === kind && !was.retry && !retry) return;
      items.set(key, { text, kind, retry });
      render();
    },
    clear(key) { if (items.delete(key)) render(); },
    has(key) { return items.has(key); },
    failing(key) { const it = items.get(key); return !!it && it.kind === 'bad'; },   // a real "isn't fetching" line, not "Still loading…"
  };
  // A picture that's kept with the page, unpacked. Same plain words when it can't be had.
  window.rgImage = async function rgImage(url, what) {
    let r;
    try { r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }); }
    catch (_) { throw new Error(`${what} couldn't be reached from this device.`); }
    if (!r.ok) throw new Error(`${what} answered with error ${r.status}.`);
    try { return await createImageBitmap(await r.blob()); } catch (_) { throw new Error(`${what} came through damaged.`); }
  };
  window.rgJSON = async function rgJSON(url, what) {
    let r;
    const local = url.startsWith('/');
    try { r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }); }
    catch (_) {
      throw new Error(local ? "rgmeteo's own server isn't answering." : `${what} couldn't be reached from this device.`);
    }
    let body = null;
    try { body = await r.json(); } catch (_) { /* not JSON: handled below */ }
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
