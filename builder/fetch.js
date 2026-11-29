const https = require('https');
const IDLE_MS = 15000;
const TOTAL_MS = 60000;
const agent = new https.Agent({ keepAlive: true, maxSockets: 8 });
const fail = (code, message, more) => Object.assign(new Error(message), { code }, more);
function httpsGet(url, { headers = {} } = {}, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'rgmeteo', ...headers }, timeout: IDLE_MS, agent }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        r.resume(); clearTimeout(total);
        if (hops >= 3) return reject(fail('RG_REDIRECT', 'too many redirects'));
        const next = new URL(r.headers.location, url).href;
        if (!next.startsWith('https:')) return reject(fail('RG_REDIRECT', 'redirected to a plain http address'));
        return httpsGet(next, { headers }, hops + 1).then(resolve, reject);
      }
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('error', (e) => { clearTimeout(total); reject(e); });
      r.on('end', () => {
        clearTimeout(total);
        if (!r.complete) return reject(fail('ECONNRESET', 'cut off'));
        resolve({ code: r.statusCode, buf: Buffer.concat(chunks) });
      });
    });
    const total = setTimeout(() => req.destroy(fail('RG_SLOW', 'too slow')), TOTAL_MS);
    req.on('timeout', () => req.destroy(fail('RG_TIMEOUT', 'no answer')));
    req.on('error', (e) => { clearTimeout(total); reject(e); });
  });
}
function plainReason(e, who) {
  const code = e && e.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `This PC couldn't look up ${who}'s address, so it's likely off the internet.`;
  if (code === 'ECONNREFUSED') return `${who} refused the connection.`;
  if (code === 'ECONNRESET' || code === 'EPIPE') return `The connection to ${who} dropped partway.`;
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH') return `This PC couldn't reach ${who}, so it's likely off the internet.`;
  if (code === 'RG_TIMEOUT' || code === 'ETIMEDOUT') return `${who} sent nothing for ${IDLE_MS / 1000} seconds.`;
  if (code === 'RG_SLOW') return `${who} was still sending one file after ${TOTAL_MS / 1000} seconds.`;
  if (code === 'RG_HTTP') return `${who} answered with error ${e.http}.`;
  if (code === 'RG_PLAIN') return e.message;
  if (code === 'RG_UNREADABLE') return `${who} sent a file that couldn't be read (${e.message}).`;
  return `Something else broke with ${who}: ${(e && e.message) || e}.`;
}
module.exports = { httpsGet, plainReason, fail, IDLE_MS, TOTAL_MS };
