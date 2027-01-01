// Scream in the store: the website and its live servers, on Cloudflare.
// /play answers {"online":true}. /play?r=NAME&k=KEY opens a live connection to one room. Everything else is the game page.
import page from './index.html';

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/, MAX = 8, LOBBY = 300, BYTES = 6000;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/play') return url.pathname === '/' || url.pathname === '/index.html' ? new Response(page, { headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-cache' } }) : new Response('Not found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return Response.json({ online: true }, { headers: { 'cache-control': 'no-store' } });
    const origin = req.headers.get('Origin');
    if (origin && new URL(origin).host !== url.host) return new Response('Wrong site', { status: 403 });
    const name = url.searchParams.get('r') || '', key = url.searchParams.get('k') || '';
    if (!NAME.test(name) || key.length < 16 || key.length > 64) return new Response('Bad request', { status: 400 });
    return env.ROOM.get(env.ROOM.idFromName(name)).fetch(req);
  }
};

// One room: passes each player's latest state to everyone else. Nothing is saved.
export class Room {
  constructor() { this.who = new Map(); }
  async fetch(req) {
    const url = new URL(req.url), lobby = url.searchParams.get('r') === 'lobby';
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.searchParams.get('k')));
    const id = [...new Uint8Array(hash)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const old = this.who.get(id);
    if (!old && this.who.size >= (lobby ? LOBBY : MAX)) { ws.send('{"t":"full"}'); ws.close(4001, 'full'); return new Response(null, { status: 101, webSocket: client }); }
    if (old) { this.who.delete(id); try { old.ws.close(4002, 'replaced'); } catch { } }
    const me = { ws, s: old ? old.s : {}, left: 80, at: Date.now() };
    this.who.set(id, me);
    this.send(ws, { t: 'all', id, p: [...this.who].map(([k, v]) => [k, v.s]) });
    this.others(id, { t: 'p', id, d: me.s });
    const gone = () => { if (this.who.get(id) === me) { this.who.delete(id); this.others(id, { t: 'bye', id }); } };
    ws.addEventListener('close', gone); ws.addEventListener('error', gone);
    ws.addEventListener('message', e => {
      const now = Date.now(); me.left = Math.min(80, me.left + (now - me.at) * .04); me.at = now;
      if (e.data === 'ping') return this.send(ws, { t: 'pong' });
      if (--me.left < 0 || typeof e.data !== 'string' || e.data.length > BYTES) return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (!m || typeof m.d !== 'object' || !m.d || Array.isArray(m.d)) return;
      const d = {}, s = { ...me.s };
      for (const k of ['g', 'w', 's']) if (k in m.d) { d[k] = m.d[k]; if (m.d[k] === null) delete s[k]; else s[k] = m.d[k]; }
      me.s = s; this.others(id, { t: 'p', id, d });
    });
    return new Response(null, { status: 101, webSocket: client });
  }
  send(ws, m) { try { ws.send(typeof m === 'string' ? m : JSON.stringify(m)); } catch { } }
  others(id, m) { const j = JSON.stringify(m); for (const [k, v] of this.who) if (k !== id) this.send(v.ws, j); }
}
