'use strict';
/* 派對小遊戲大集合 — 80 款原創派對小遊戲，2–8 人連線 + AI 補位。
   Zero-dependency Node server. Exports createHandler() (req.url pre-stripped
   of mount prefix); direct run listens on PORT (default 8795). */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MECHANICS, GAMES } = require('./minigames.js');

const CLIENT_HTML = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
const FAST = process.env.PARTY_FAST === '1';           // tests: short countdown
const COUNTDOWN_MS = FAST ? 30 : 3000;
const GRACE_MS = FAST ? 2000 : 4000;                  // submit grace after timer
const COLORS = ['#e63946', '#1d6fd1', '#f4a261', '#06d6a0', '#7b2dbe', '#ef476f', '#e9c46a', '#118ab2'];
const AVATARS = ['🦊', '🐼', '🐸', '🦁', '🐙', '🦄', '🐧', '🤖'];
const AI_NAMES = ['AI 小狐', 'AI 熊貓', 'AI 青蛙', 'AI 獅子', 'AI 章魚', 'AI 獨角獸', 'AI 企鵝'];
const PLACEMENT_POINTS = [10, 7, 5, 3, 2, 1, 1, 1];  // coins by placement

class GameError extends Error {}
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const randInt = (lo, hi) => Math.floor(rand(lo, hi + 1));
const gameById = id => GAMES.find(g => g.id === id);

/* ---------------- challenge generation (server-side) ----------------
   Graded mechanics: answers stay on the server, client only sees questions.
   Action mechanics: client reports a score, server caps it (anti-cheat). */
const GRADED = new Set(['quiz', 'count', 'odd', 'memory', 'guess']);
function makeChallenge(game) {
  const d = game.difficulty;
  switch (game.mechanic) {
    case 'quiz': {
      const qs = [], answers = [];
      for (let i = 0; i < 8; i++) {
        let q, ans;
        const kind = game.name.includes('乘法') ? 'mul' : game.name.includes('比大小') ? 'cmp'
          : game.name.includes('奇偶') ? 'parity' : ['add', 'sub', 'mul', 'cmp'][randInt(0, 3)];
        if (kind === 'add') { const a = randInt(6, 40 * d), b = randInt(6, 40 * d); q = `${a} + ${b} = ?`; ans = a + b; }
        else if (kind === 'sub') { const a = randInt(20, 60 * d), b = randInt(3, a - 1); q = `${a} − ${b} = ?`; ans = a - b; }
        else if (kind === 'mul') { const a = randInt(3, 9 + d * 3), b = randInt(3, 9); q = `${a} × ${b} = ?`; ans = a * b; }
        else if (kind === 'cmp') { const a = randInt(11, 99), b = randInt(11, 99); q = `哪個比較大？`; ans = Math.max(a, b); var opts2 = [a, b]; }
        else { const a = randInt(11, 99); q = `${a} 是奇數還是偶數？`; ans = a % 2 ? '奇數' : '偶數'; var opts2 = ['奇數', '偶數']; }
        let options;
        if (opts2) { options = shuffle([...new Set(opts2)]); if (options.length < 2) options.push(ans + 1); }
        else {
          const set = new Set([ans]);
          while (set.size < 4) set.add(ans + [1, -1, 2, -2, 10, -10, 5][randInt(0, 6)]);
          options = shuffle([...set]);
        }
        qs.push({ q, options }); answers.push(options.indexOf(ans));
      }
      return { pub: { questions: qs }, answers };
    }
    case 'count': {
      const rounds = [], answers = [];
      for (let i = 0; i < 5; i++) {
        const count = randInt(5, 9 + d * 5);
        const items = Array.from({ length: count }, () => ({ x: rand(4, 92), y: rand(6, 88), s: rand(26, 44) }));
        const set = new Set([count]);
        while (set.size < 4) { const v = count + randInt(-4, 4); if (v > 0) set.add(v); }
        const options = shuffle([...set]);
        rounds.push({ items, options }); answers.push(options.indexOf(count));
      }
      return { pub: { rounds }, answers };
    }
    case 'odd': {
      const pairs = [['🐱', '🐶'], ['🐧', '🦆'], ['🍄', '🌷'], ['🤖', '👾'], ['🎃', '🍊'], ['🍎', '🍐'], ['⭐', '🌙'], ['🐸', '🦎']];
      const rounds = [], answers = [];
      for (let i = 0; i < 5; i++) {
        const [main, odd] = pairs[randInt(0, pairs.length - 1)];
        const size = 16 + d * 9;                       // 25 / 34 / 43 cells
        const oddIdx = randInt(0, size - 1);
        rounds.push({ main, odd, size, oddIdx }); answers.push(oddIdx); // oddIdx needed to render
      }
      return { pub: { rounds }, answers };
    }
    case 'memory': {
      const seqs = [0, 1, 2].map(i => Array.from({ length: 4 + i + d }, () => randInt(0, 3)));
      return { pub: { sequences: seqs }, answers: seqs };
    }
    case 'guess': {
      const max = [50, 100, 200][d - 1];
      const secrets = [randInt(1, max), randInt(1, max), randInt(1, max)];
      return { pub: { max, rounds: 3 }, answers: secrets };
    }
    default:
      return { pub: { seed: randInt(1, 1e9) }, answers: null };
  }
}
function gradeAnswers(game, challenge, answers, elapsedMs) {
  if (!Array.isArray(answers)) return 0;
  const speedBonus = Math.max(0, 1 - elapsedMs / (game.duration * 1000)) * 0.25;
  if (game.mechanic === 'memory') {
    let correct = 0, total = 0;
    challenge.answers.forEach((seq, i) => {
      total += seq.length;
      const got = Array.isArray(answers[i]) ? answers[i] : [];
      for (let k = 0; k < seq.length; k++) if (got[k] === seq[k]) correct++; else break;
    });
    return Math.round((correct / total) * game.maxScore * (0.75 + speedBonus));
  }
  if (game.mechanic === 'guess') {
    // answers = guesses used per round (client reveals secret via hints locally?
    // no: client sends its guess list; server checks against secrets)
    let score = 0;
    challenge.answers.forEach((secret, i) => {
      const guesses = Array.isArray(answers[i]) ? answers[i] : [];
      const hit = guesses.indexOf(secret);
      if (hit >= 0) score += Math.max(60, 334 - hit * 45);
    });
    return Math.min(game.maxScore, score);
  }
  let correct = 0;
  challenge.answers.forEach((a, i) => { if (answers[i] === a) correct++; });
  return Math.round((correct / challenge.answers.length) * game.maxScore * (0.75 + speedBonus));
}

/* ---------------- rooms ---------------- */
const rooms = new Map();
function newPlayer(name, isAI, idx) {
  return {
    id: crypto.randomBytes(4).toString('hex'), name, isAI,
    token: crypto.randomBytes(12).toString('hex'),
    color: COLORS[idx % COLORS.length], avatar: AVATARS[idx % AVATARS.length],
    coins: 0, wins: 0, skill: rand(0.7, 1.15),
  };
}
function createRoom(nickname) {
  let code;
  do { code = Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[randInt(0, 30)]).join(''); } while (rooms.has(code));
  const host = newPlayer(nickname || '玩家', false, 0);
  const room = {
    code, hostId: host.id, phase: 'lobby', players: [host],
    mode: 'single', totalRounds: 1, roundIndex: 0, queue: [],
    currentGame: null, challenge: null, startAt: 0, endsAt: 0,
    submissions: new Map(), results: null, history: [], log: [],
  };
  rooms.set(code, room);
  return { room, player: host };
}
const playerByToken = (room, token) => room.players.find(p => p.token === token);
function requireHost(room, token) {
  const p = playerByToken(room, token);
  if (!p) throw new GameError('找不到玩家');
  if (p.id !== room.hostId) throw new GameError('只有房主可以操作');
  return p;
}

function startRound(room) {
  const gameId = room.queue[room.roundIndex];
  room.currentGame = gameById(gameId);
  room.challenge = makeChallenge(room.currentGame);
  room.submissions = new Map();
  room.guessState = new Map();
  room.results = null;
  room.phase = 'playing';
  room.startAt = Date.now() + COUNTDOWN_MS;
  room.endsAt = room.startAt + room.currentGame.duration * 1000;
  room.log.push(`第 ${room.roundIndex + 1} 回合：${room.currentGame.name}`);
}
function aiScore(room, p) {
  const m = MECHANICS[room.currentGame.mechanic];
  return Math.min(room.currentGame.maxScore, Math.round(rand(m.ai[0], m.ai[1]) * p.skill));
}
function finishRound(room) {
  if (room.phase !== 'playing') return;
  for (const p of room.players) {
    if (p.isAI && !room.submissions.has(p.id)) room.submissions.set(p.id, aiScore(room, p));
    if (!room.submissions.has(p.id)) room.submissions.set(p.id, 0);   // timeout / disconnect
  }
  const ranked = room.players
    .map(p => ({ playerId: p.id, name: p.name, avatar: p.avatar, color: p.color, isAI: p.isAI, score: room.submissions.get(p.id) }))
    .sort((a, b) => b.score - a.score);
  let place = 0;
  ranked.forEach((r, i) => {
    if (i > 0 && r.score < ranked[i - 1].score) place = i;
    r.place = place + 1;
    r.points = PLACEMENT_POINTS[Math.min(place, PLACEMENT_POINTS.length - 1)];
    const p = room.players.find(x => x.id === r.playerId);
    p.coins += r.points;
    if (r.place === 1) p.wins += 1;
    r.coins = p.coins;
  });
  room.results = ranked;
  room.history.push({ gameId: room.currentGame.id, name: room.currentGame.name, results: ranked });
  room.phase = room.roundIndex + 1 >= room.totalRounds ? 'finished' : 'results';
}
function maybeFinish(room) {
  if (room.phase !== 'playing') return;
  const humans = room.players.filter(p => !p.isAI);
  const allIn = humans.every(p => room.submissions.has(p.id));
  if (allIn || Date.now() > room.endsAt + GRACE_MS) finishRound(room);
}
function ranking(room) {
  return [...room.players]
    .sort((a, b) => b.coins - a.coins || b.wins - a.wins)
    .map(p => ({ playerId: p.id, name: p.name, avatar: p.avatar, color: p.color, isAI: p.isAI, coins: p.coins, wins: p.wins }));
}
function publicState(room, viewer) {
  maybeFinish(room);
  return {
    code: room.code, phase: room.phase, hostId: room.hostId, youId: viewer ? viewer.id : null,
    mode: room.mode, totalRounds: room.totalRounds, roundIndex: room.roundIndex,
    players: room.players.map(p => ({
      id: p.id, name: p.name, avatar: p.avatar, color: p.color, isAI: p.isAI,
      coins: p.coins, wins: p.wins, submitted: room.submissions.has(p.id),
    })),
    currentGame: room.currentGame, challenge: room.challenge ? room.challenge.pub : null,
    startAt: room.startAt, endsAt: room.endsAt, serverNow: Date.now(),
    results: room.results, ranking: ranking(room),
    history: room.history.map(h => ({ gameId: h.gameId, name: h.name })),
    log: room.log.slice(-8),
  };
}

/* ---------------- HTTP ---------------- */
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) reject(new GameError('資料太大')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new GameError('格式錯誤')); } });
    req.on('error', reject);
  });
}

function createHandler() {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && parts.length === 0) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(CLIENT_HTML);
      }
      if (req.method === 'GET' && parts.join('/') === 'api/minigames') {
        return send(res, 200, { games: GAMES, mechanics: MECHANICS });
      }
      if (req.method === 'POST' && parts.join('/') === 'api/rooms') {
        const body = await readBody(req);
        const { room, player } = createRoom(String(body.nickname || '').slice(0, 12));
        return send(res, 200, { roomCode: room.code, playerId: player.id, token: player.token });
      }
      if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2]) {
        const room = rooms.get(parts[2].toUpperCase());
        if (!room) return send(res, 404, { error: '找不到房間' });
        const action = parts[3];
        if (req.method === 'GET' && action === 'state') {
          return send(res, 200, publicState(room, playerByToken(room, url.searchParams.get('token'))));
        }
        if (req.method !== 'POST') return send(res, 405, { error: 'method' });
        const body = await readBody(req);
        if (action === 'join') {
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
          if (room.players.length >= 8) throw new GameError('房間已滿（最多 8 人）');
          const p = newPlayer(String(body.nickname || '玩家').slice(0, 12), false, room.players.length);
          room.players.push(p);
          return send(res, 200, { roomCode: room.code, playerId: p.id, token: p.token });
        }
        if (action === 'ai') {
          requireHost(room, body.token);
          if (room.phase !== 'lobby') throw new GameError('遊戲中不能加 AI');
          const want = body.fillTo ? Math.min(8, body.fillTo) : room.players.length + 1;
          while (room.players.length < want) {
            const idx = room.players.length;
            room.players.push(newPlayer(AI_NAMES[(idx - 1) % AI_NAMES.length], true, idx));
          }
          return send(res, 200, publicState(room, playerByToken(room, body.token)));
        }
        if (action === 'removeAi') {
          requireHost(room, body.token);
          const i = room.players.findIndex(p => p.isAI);
          if (i >= 0 && room.phase === 'lobby') room.players.splice(i, 1);
          return send(res, 200, publicState(room, playerByToken(room, body.token)));
        }
        if (action === 'start') {
          requireHost(room, body.token);
          if (room.players.length < 2) throw new GameError('至少要 2 位玩家（可以加 AI 補位）');
          room.players.forEach(p => { p.coins = 0; p.wins = 0; });
          room.history = []; room.roundIndex = 0;
          if (body.mode === 'party') {
            room.mode = 'party';
            room.totalRounds = [3, 5, 10].includes(body.rounds) ? body.rounds : 5;
            room.queue = shuffle(GAMES.map(g => g.id)).slice(0, room.totalRounds);
          } else {
            room.mode = 'single'; room.totalRounds = 1;
            const g = gameById(body.gameId) || GAMES[randInt(0, GAMES.length - 1)];
            room.queue = [g.id];
          }
          startRound(room);
          return send(res, 200, publicState(room, playerByToken(room, body.token)));
        }
        if (action === 'submit') {
          const p = playerByToken(room, body.token);
          if (!p) throw new GameError('找不到玩家');
          if (room.phase !== 'playing') throw new GameError('現在不能交成績');
          if (Date.now() < room.startAt - 250) throw new GameError('還沒開始');
          if (!room.submissions.has(p.id)) {
            const game = room.currentGame;
            let score;
            if (GRADED.has(game.mechanic) && game.mechanic !== 'guess') {
              score = gradeAnswers(game, room.challenge, body.answers, Date.now() - room.startAt);
            } else if (game.mechanic === 'guess') {
              const st = (room.guessState && room.guessState.get(p.id)) || { counts: [], hits: [] };
              score = 0;
              st.hits.forEach((hit, i) => { if (hit) score += Math.max(60, 334 - (st.counts[i] - 1) * 45); });
              score = Math.min(game.maxScore, score);
            } else {
              // action mechanics: client-reported score, sanity-capped
              score = Math.max(0, Math.min(game.maxScore, Math.floor(Number(body.score) || 0)));
              if (game.mechanic === 'mash') {
                const secs = Math.min(game.duration, (Date.now() - room.startAt) / 1000);
                score = Math.min(score, Math.ceil(secs * 15) + 5);   // ≤15 taps/sec
              }
              if (game.mechanic === 'reaction' && score > 950) score = 950; // <50ms = not human
            }
            room.submissions.set(p.id, score);
          }
          maybeFinish(room);
          return send(res, 200, publicState(room, p));
        }
        if (action === 'guess') {
          const p = playerByToken(room, body.token);
          if (!p || room.phase !== 'playing' || room.currentGame.mechanic !== 'guess') throw new GameError('現在不能猜');
          if (!room.guessState) room.guessState = new Map();
          if (!room.guessState.has(p.id)) room.guessState.set(p.id, { counts: [0, 0, 0], hits: [false, false, false] });
          const st = room.guessState.get(p.id);
          const r = Math.min(2, Math.max(0, body.round | 0));
          const secret = room.challenge.answers[r];
          const v = Number(body.value);
          if (!st.hits[r]) st.counts[r] += 1;
          if (v === secret) st.hits[r] = true;
          return send(res, 200, { hint: v === secret ? 'hit' : v < secret ? 'higher' : 'lower', guesses: st.counts[r] });
        }
        if (action === 'next') {
          requireHost(room, body.token);
          if (room.phase === 'results') { room.roundIndex += 1; startRound(room); }
          else if (room.phase === 'finished') { room.phase = 'lobby'; room.currentGame = null; room.results = null; }
          return send(res, 200, publicState(room, playerByToken(room, body.token)));
        }
        if (action === 'lobby') {
          requireHost(room, body.token);
          room.phase = 'lobby'; room.currentGame = null; room.results = null; room.submissions = new Map();
          return send(res, 200, publicState(room, playerByToken(room, body.token)));
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, e instanceof GameError ? 400 : 500, { error: e.message || '錯誤' });
    }
  };
}

if (require.main === module) {
  const port = process.env.PORT || 8795;
  http.createServer(createHandler()).listen(port, () => console.log('party minigames on ' + port));
}
module.exports = { createHandler, _internals: { rooms, GAMES, MECHANICS, makeChallenge, gradeAnswers } };
