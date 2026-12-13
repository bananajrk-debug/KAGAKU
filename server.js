// 化学式マスター サーバー
// index.html を配信し、ランキングとオンライン対戦（部屋番号制）を受け持つ
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '10kb' }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// index.html と同じモード名
const MODES = ['build_ion', 'build_mol', 'n2f', 'f2n', 'mix', 'ab', 'st', 'val', 'bl'];
const STYLES = ['ta', 'sv'];
const ROUND_SEC = 60;
const START_DELAY = 3500;

const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12) || 'ななし';
const clampInt = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));

// ---------- ランキング（メモリ上に保存。サーバーが再起動すると消える） ----------
const ranks = {};

app.get('/api/rank', (req, res) => {
  const key = String(req.query.key || '');
  res.json(ranks[key] || []);
});

app.post('/api/rank', (req, res) => {
  const { mode, style, name, score } = req.body || {};
  if (!MODES.includes(mode) || !STYLES.includes(style)) return res.status(400).json({ ok: false });
  const sc = Math.floor(Number(score));
  if (!Number.isFinite(sc) || sc < 0 || sc > 100000) return res.status(400).json({ ok: false });
  const key = mode + '_' + style;
  const list = ranks[key] || (ranks[key] = []);
  const entry = { name: cleanName(name), score: sc, at: Date.now() };
  list.push(entry);
  list.sort((a, b) => b.score - a.score || a.at - b.at);
  if (list.length > 20) list.length = 20;
  res.json({ ok: true, rank: list.indexOf(entry) + 1 });
});

// ---------- オンライン対戦 ----------
const rooms = new Map(); // code -> { host, mode, playing, players: Map(id -> {name,score,ok,miss}), timer }

function newCode() {
  let c;
  do { c = String(Math.floor(1000 + Math.random() * 9000)); } while (rooms.has(c));
  return c;
}

function sendState(code) {
  const r = rooms.get(code);
  if (!r) return;
  io.to(code).emit('room:state', {
    code,
    host: r.host,
    mode: r.mode,
    playing: r.playing,
    players: [...r.players].map(([id, p]) => ({ id, name: p.name, score: p.score, ok: p.ok, miss: p.miss }))
  });
}

io.on('connection', socket => {
  let joined = null;

  function join(code, name) {
    joined = code;
    socket.join(code);
    rooms.get(code).players.set(socket.id, { name: cleanName(name), score: 0, ok: 0, miss: 0 });
    sendState(code);
  }

  function leave() {
    if (!joined) return;
    const code = joined;
    const r = rooms.get(code);
    socket.leave(code);
    joined = null;
    if (!r) return;
    r.players.delete(socket.id);
    if (r.players.size === 0) {
      clearTimeout(r.timer);
      rooms.delete(code);
    } else {
      if (r.host === socket.id) r.host = r.players.keys().next().value;
      sendState(code);
    }
  }

  socket.on('room:create', (data, cb) => {
    if (typeof cb !== 'function') return;
    leave();
    const code = newCode();
    rooms.set(code, { host: socket.id, mode: 'n2f', playing: false, players: new Map(), timer: null });
    join(code, data && data.name);
    cb({ ok: true, code });
  });

  socket.on('room:join', (data, cb) => {
    if (typeof cb !== 'function') return;
    const code = String((data && data.code) || '').trim();
    const r = rooms.get(code);
    if (!r) return cb({ ok: false, msg: 'その部屋は見つかりません' });
    if (r.players.size >= 8) return cb({ ok: false, msg: '満員です（8人まで）' });
    if (r.playing) return cb({ ok: false, msg: '試合中です。終わってから入ってください' });
    leave();
    join(code, data && data.name);
    cb({ ok: true, code });
  });

  socket.on('room:mode', data => {
    const r = rooms.get(joined);
    const mode = data && data.mode;
    if (r && r.host === socket.id && !r.playing && MODES.includes(mode)) {
      r.mode = mode;
      sendState(joined);
    }
  });

  socket.on('room:start', () => {
    const code = joined;
    const r = rooms.get(code);
    if (!r || r.host !== socket.id || r.playing) return;
    r.playing = true;
    for (const p of r.players.values()) { p.score = 0; p.ok = 0; p.miss = 0; }
    const seed = Math.floor(Math.random() * 1e9);
    io.to(code).emit('room:go', { seed, mode: r.mode, delay: START_DELAY, dur: ROUND_SEC });
    sendState(code);
    r.timer = setTimeout(() => {
      if (!rooms.has(code)) return;
      r.playing = false;
      const results = [...r.players.values()]
        .map(p => ({ name: p.name, score: p.score, ok: p.ok, miss: p.miss }))
        .sort((a, b) => b.score - a.score || b.ok - a.ok);
      io.to(code).emit('room:end', { results });
      sendState(code);
    }, START_DELAY + ROUND_SEC * 1000 + 1500);
  });

  socket.on('play:score', data => {
    const r = rooms.get(joined);
    if (!r || !r.playing) return;
    const p = r.players.get(socket.id);
    if (!p) return;
    p.score = clampInt(data && data.score, 100000);
    p.ok = clampInt(data && data.ok, 1000);
    p.miss = clampInt(data && data.miss, 1000);
    sendState(joined);
  });

  socket.on('room:leave', leave);
  socket.on('disconnect', leave);
});

server.listen(PORT, () => console.log('化学式マスター: http://localhost:' + PORT));
