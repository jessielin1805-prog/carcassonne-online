// 抽鬼牌 (Old Maid) 線上對戰伺服器 — Node.js, 僅使用內建模組 (http/fs/path/crypto)
// 模組合約: module.exports = { createHandler }; handler 處理 GET / (client.html) 與 /api/... (路徑前綴已剝除)
// 直接執行: node server.js (PORT 預設 8806; HOST 或 RENDER 存在時綁 0.0.0.0, 否則 127.0.0.1)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_PLAYERS = 4;
const MIN_PLAYERS = 2;
const MAX_ROUNDS = 3;
const DECK_TOTAL = 53; // 52 + 1 鬼牌
const SUITS = ['spade', 'heart', 'diamond', 'club'];
const AI_NAMES = ['AI 小丑', 'AI 鬼靈精', 'AI 撲克臉'];

class GameError extends Error {
  constructor(message, status) { super(message); this.status = status || 400; }
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function buildDeck() {
  const deck = [];
  for (const suit of SUITS) for (let rank = 1; rank <= 13; rank++) deck.push({ suit, rank });
  deck.push({ suit: 'joker', rank: 0 });
  return shuffle(deck);
}
const isJoker = c => c.suit === 'joker';

// 移除手牌中的對子 (同點數任意花色); 鬼牌永不配對。回傳 { hand, pairs }
function removePairs(hand) {
  const counts = new Map();
  for (const c of hand) if (!isJoker(c)) counts.set(c.rank, (counts.get(c.rank) || 0) + 1);
  const keepQuota = new Map();
  let pairs = 0;
  for (const [rank, n] of counts) { keepQuota.set(rank, n % 2); pairs += Math.floor(n / 2); }
  const kept = [];
  const seen = new Map();
  for (const c of hand) {
    if (isJoker(c)) { kept.push(c); continue; }
    const s = seen.get(c.rank) || 0;
    if (s < keepQuota.get(c.rank)) { kept.push(c); seen.set(c.rank, s + 1); }
  }
  return { hand: kept, pairs };
}

// ---------- 房間 ----------
const rooms = new Map();
let playerSeq = 0;
function newPlayer(name, isAI) {
  return {
    id: 'p' + (++playerSeq),
    name, isAI: !!isAI,
    token: isAI ? null : crypto.randomBytes(16).toString('hex'),
    hand: [], score: 0, lastSeen: Date.now(),
  };
}
function newRoom(hostName) {
  if (rooms.size >= 500) return null;
  let code;
  do {
    code = '';
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    for (let i = 0; i < 5; i++) code += chars[crypto.randomInt(chars.length)];
  } while (rooms.has(code));
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host],
    phase: 'lobby', // lobby | playing | roundEnd | finished
    round: 0, currentIdx: 0,
    finishedOrder: [], loserId: null,
    discardCount: 0, // 已丟棄的對子牌張數 (偶數)
    lastDraw: null, drawSeq: 0,
    lastRoundScores: {}, roundRanking: [],
    log: [], aiTimer: null, lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, host.name + ' 建立了房間');
  return { room, player: host };
}
function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 80) room.log.splice(0, room.log.length - 80);
}
// 閒置房間清除
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > 2 * 60 * 60 * 1000) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

const activePlayers = room => room.players.filter(p => p.hand.length > 0);
function currentPlayer(room) { return room.players[room.currentIdx] || null; }
// 順時針下一位還有牌的玩家 (抽牌對象)
function targetOf(room, drawer) {
  const n = room.players.length;
  const start = room.players.indexOf(drawer);
  for (let step = 1; step <= n; step++) {
    const p = room.players[(start + step) % n];
    if (p !== drawer && p.hand.length > 0) return p;
  }
  return null;
}
function markFinished(room, player) {
  if (player.hand.length === 0 && !room.finishedOrder.includes(player.id)) {
    room.finishedOrder.push(player.id);
    log(room, '🎉 ' + player.name + ' 手牌清空，安全下莊！（第 ' + room.finishedOrder.length + ' 名）');
    return true;
  }
  return false;
}

function startMatch(room) {
  for (const p of room.players) p.score = 0;
  room.round = 1;
  startRound(room);
}
function startRound(room) {
  const deck = buildDeck();
  for (const p of room.players) p.hand = [];
  // 輪流發牌, 盡量平均 (53 張)
  deck.forEach((card, i) => room.players[i % room.players.length].hand.push(card));
  room.finishedOrder = [];
  room.loserId = null;
  room.discardCount = 0;
  room.lastDraw = null;
  room.lastRoundScores = {};
  room.roundRanking = [];
  room.phase = 'playing';
  log(room, '—— 第 ' + room.round + ' / ' + MAX_ROUNDS + ' 局開始！53 張牌（含 1 張鬼牌）發完 ——');
  // 開局自動丟對子
  for (const p of room.players) {
    const r = removePairs(p.hand);
    p.hand = shuffle(r.hand); // 內部順序打亂, 位置抽牌才有意義
    room.discardCount += r.pairs * 2;
    if (r.pairs > 0) log(room, p.name + ' 開局丟掉 ' + r.pairs + ' 對，剩 ' + p.hand.length + ' 張');
  }
  for (const p of room.players) markFinished(room, p);
  if (checkRoundEnd(room)) return;
  // 起始抽牌者輪替 (第 r 局由第 r 位玩家先抽), 跳過已下莊者
  let idx = (room.round - 1) % room.players.length;
  while (room.players[idx].hand.length === 0) idx = (idx + 1) % room.players.length;
  room.currentIdx = idx;
  log(room, '由 ' + currentPlayer(room).name + ' 先抽牌');
  scheduleAI(room);
}

// 只剩一位還有牌 -> 他拿著鬼牌, 本局結束。回傳是否已結束
function checkRoundEnd(room) {
  const active = activePlayers(room);
  if (active.length > 1) return false;
  const loser = active[0] || null;
  room.loserId = loser ? loser.id : null;
  if (loser) log(room, '👻 鬼牌最後在 ' + loser.name + ' 手上，' + loser.name + ' 輸了這一局！');
  // 計分: 第 k 名下莊得 (人數 - k) 分, 輸家 0 分 (4 人: +3/+2/+1/0)
  const n = room.players.length;
  room.lastRoundScores = {};
  room.roundRanking = room.finishedOrder.slice();
  if (loser) room.roundRanking.push(loser.id);
  room.roundRanking.forEach((id, i) => {
    const pts = i < room.finishedOrder.length ? (n - (i + 1)) : 0;
    room.lastRoundScores[id] = pts;
    const p = room.players.find(pl => pl.id === id);
    if (p) p.score += pts;
  });
  room.phase = room.round >= MAX_ROUNDS ? 'finished' : 'roundEnd';
  if (room.phase === 'finished') log(room, '🏆 三局打完，比賽結束！');
  return true;
}

function advanceTurn(room) {
  const n = room.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (room.currentIdx + step) % n;
    if (room.players[idx].hand.length > 0) { room.currentIdx = idx; return; }
  }
}

// 抽牌動作: drawer 從順時針下一位有牌玩家的手牌中抽第 index 張 (位置)
function applyDraw(room, drawer, index) {
  if (room.phase !== 'playing') throw new GameError('目前不在抽牌階段');
  if (currentPlayer(room).id !== drawer.id) throw new GameError('還沒輪到你抽牌', 403);
  const target = targetOf(room, drawer);
  if (!target) throw new GameError('沒有可以抽牌的對象');
  if (!Number.isInteger(index) || index < 0 || index >= target.hand.length) {
    throw new GameError('抽牌位置不正確（對方有 ' + target.hand.length + ' 張牌）');
  }
  const [card] = target.hand.splice(index, 1);
  shuffle(target.hand); // 被抽後重新洗牌, 位置不洩漏資訊
  drawer.hand.push(card);
  const r = removePairs(drawer.hand);
  drawer.hand = shuffle(r.hand);
  room.discardCount += r.pairs * 2;
  room.drawSeq++;
  const targetFinished = markFinished(room, target);
  const drawerFinished = markFinished(room, drawer);
  room.lastDraw = {
    seq: room.drawSeq, drawerId: drawer.id, targetId: target.id, index,
    pairsDiscarded: r.pairs, drawerFinished, targetFinished,
  };
  log(room, drawer.name + ' 從 ' + target.name + ' 手中抽了 1 張' +
    (r.pairs > 0 ? '，湊成對子丟掉 ' + r.pairs + ' 對！' : '，沒有湊成對子。') +
    '（' + drawer.name + ' 剩 ' + drawer.hand.length + ' 張，' + target.name + ' 剩 ' + target.hand.length + ' 張）');
  if (checkRoundEnd(room)) return room.lastDraw;
  advanceTurn(room);
  scheduleAI(room);
  return room.lastDraw;
}

// ---------- AI ----------
function aiMove(room) {
  const ai = currentPlayer(room);
  if (!ai || !ai.isAI || room.phase !== 'playing') return;
  const target = targetOf(room, ai);
  if (!target) return;
  // 隨機位置 (避開上次自己抽到鬼牌的位置——若記得; 簡化為純隨機加微偏好中間)
  let index = crypto.randomInt(target.hand.length);
  if (ai.avoidIndex != null && target.hand.length > 1 && index === ai.avoidIndex) {
    index = (index + 1) % target.hand.length;
  }
  const before = ai.hand.some(isJoker);
  try {
    applyDraw(room, ai, index);
    if (!before && ai.hand.some(isJoker)) ai.avoidIndex = index; // 記住鬼牌大概位置, 下次避開
  } catch (e) {
    console.error('AI 抽牌失敗:', e.message);
  }
}
function scheduleAI(room) {
  if (room.phase !== 'playing' || room.aiTimer) return;
  const cur = currentPlayer(room);
  if (!cur || !cur.isAI) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiMove(room); } catch (e) { console.error('AI move error:', e); }
  }, 700);
  if (room.aiTimer.unref) room.aiTimer.unref();
}

// ---------- 狀態序列化 (個人化: 只有自己的手牌可見) ----------
function sortedHand(hand) {
  return hand.slice().sort((a, b) => {
    if (isJoker(a)) return 1;
    if (isJoker(b)) return -1;
    return a.rank - b.rank || SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit);
  });
}
function publicState(room, you) {
  const now = Date.now();
  const playing = room.phase === 'playing';
  const cur = playing ? currentPlayer(room) : null;
  const target = cur ? targetOf(room, cur) : null;
  const finishRank = {};
  room.finishedOrder.forEach((id, i) => { finishRank[id] = i + 1; });
  const state = {
    roomCode: room.code,
    phase: room.phase,
    hostId: room.hostId,
    round: room.round,
    maxRounds: MAX_ROUNDS,
    deckTotal: DECK_TOTAL,
    discardCount: room.discardCount,
    pairsDiscarded: room.discardCount / 2,
    players: room.players.map(p => ({
      id: p.id, name: p.name, score: p.score, isAI: p.isAI,
      isHost: p.id === room.hostId,
      online: p.isAI || (now - p.lastSeen < 10000),
      handCount: p.hand.length,
      finishedRank: finishRank[p.id] || null,
      isLoser: room.loserId === p.id,
    })),
    currentPlayerId: cur ? cur.id : null,
    targetPlayerId: target ? target.id : null,
    finishedOrder: room.finishedOrder.slice(),
    loserId: room.loserId,
    lastDraw: room.lastDraw,
    lastRoundScores: room.lastRoundScores,
    roundRanking: room.roundRanking.slice(),
    log: room.log.slice(-40),
    you: null,
  };
  if (you) {
    state.you = {
      playerId: you.id,
      isHost: you.id === room.hostId,
      isCurrent: !!(cur && cur.id === you.id),
      hand: sortedHand(you.hand),
      hasJoker: you.hand.some(isJoker),
      finishedRank: finishRank[you.id] || null,
    };
  }
  return state;
}

// ---------- HTTP ----------
const CLIENT_PATH = path.join(__dirname, 'client.html');
let clientHtml = '';
try { clientHtml = fs.readFileSync(CLIENT_PATH, 'utf8'); } catch (e) { console.error('client.html 讀取失敗:', e.message); }

const rateMap = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (rateMap.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now);
  rateMap.set(ip, arr);
  if (rateMap.size > 10000) rateMap.clear();
  return arr.length > 2400;
}
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 16384) { reject(new GameError('請求內容過大', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new GameError('JSON 格式錯誤')); }
    });
    req.on('error', reject);
  });
}
function cleanNickname(n) {
  const s = String(n || '').trim().slice(0, 12);
  return s || '玩家';
}
function authPlayer(room, token) {
  const p = room.players.find(pl => pl.token && pl.token === token);
  if (!p) throw new GameError('身分驗證失敗，請重新加入房間', 401);
  p.lastSeen = Date.now();
  room.lastActivity = Date.now();
  return p;
}

async function handle(req, res) {
  try {
    const ip = clientIp(req) || 'unknown';
    if (rateLimited(ip)) return sendJson(res, 429, { error: '請求太頻繁，請稍後再試' });
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(clientHtml);
    }
    if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, { ok: true });

    if (req.method === 'POST' && pathname === '/api/rooms') {
      const body = await readBody(req);
      const created = newRoom(cleanNickname(body.nickname));
      if (!created) return sendJson(res, 503, { error: '房間數量已達上限，請稍後再試' });
      return sendJson(res, 200, { roomCode: created.room.code, playerId: created.player.id, token: created.player.token });
    }

    const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|start|draw|play|next-round|rematch|state)$/);
    if (m) {
      const code = m[1].toUpperCase();
      const action = m[2];
      const room = rooms.get(code);
      if (!room) return sendJson(res, 404, { error: '找不到這個房間代碼' });
      room.lastActivity = Date.now();

      if (action === 'state' && req.method === 'GET') {
        const you = authPlayer(room, url.searchParams.get('token') || '');
        return sendJson(res, 200, publicState(room, you));
      }
      if (req.method !== 'POST') return sendJson(res, 405, { error: '方法不允許' });
      const body = await readBody(req);

      if (action === 'join') {
        // 暱稱回收: 同名真人玩家離線逾 30 秒時, 用原暱稱重新加入即可回到座位
        const reclaimName = cleanNickname(body.nickname);
        const reclaim = room.players.find(p => !p.isAI && p.name === reclaimName && (!p.lastSeen || Date.now() - p.lastSeen > 30000));
        if (reclaim) {
          reclaim.lastSeen = Date.now();
          log(room, reclaim.name + ' 重新連線回到座位');
          return sendJson(res, 200, { playerId: reclaim.id, token: reclaim.token, rejoined: true });
        }
        if (room.phase !== 'lobby') return sendJson(res, 400, { error: '遊戲已經開始，無法加入' });
        if (room.players.length >= MAX_PLAYERS) return sendJson(res, 400, { error: '房間已滿（最多 ' + MAX_PLAYERS + ' 人）' });
        const p = newPlayer(cleanNickname(body.nickname), false);
        room.players.push(p);
        log(room, p.name + ' 加入了房間');
        return sendJson(res, 200, { playerId: p.id, token: p.token });
      }
      const player = authPlayer(room, body.token || '');
      if (action === 'ai') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
        if (room.players.length >= MAX_PLAYERS) throw new GameError('房間已滿（最多 ' + MAX_PLAYERS + ' 人）');
        const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 玩家', true);
        room.players.push(ai);
        log(room, ai.name + ' 加入了房間');
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'start') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
        if (room.players.length < MIN_PLAYERS) throw new GameError('至少需要 ' + MIN_PLAYERS + ' 位玩家（含 AI）才能開始');
        startMatch(room);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'draw' || action === 'play') {
        const lastDraw = applyDraw(room, player, body.index);
        return sendJson(res, 200, { ok: true, lastDraw });
      }
      if (action === 'next-round') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始下一局', 403);
        if (room.phase !== 'roundEnd') throw new GameError('目前不在局與局之間');
        room.round++;
        startRound(room);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'rematch') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以重開比賽', 403);
        if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
        room.phase = 'lobby';
        room.round = 0; room.finishedOrder = []; room.loserId = null;
        room.discardCount = 0; room.lastDraw = null;
        room.lastRoundScores = {}; room.roundRanking = [];
        for (const p of room.players) { p.score = 0; p.hand = []; }
        log(room, '房主重開了比賽，回到大廳');
        return sendJson(res, 200, { ok: true });
      }
    }
    return sendJson(res, 404, { error: '找不到這個路徑' });
  } catch (e) {
    if (e instanceof GameError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    return sendJson(res, 500, { error: '伺服器錯誤' });
  }
}

function createHandler() { return handle; }

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 8806;
  const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
  http.createServer(handle).listen(PORT, HOST, () => {
    console.log('抽鬼牌線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}
module.exports = { createHandler, rooms, newRoom, newPlayer, startMatch, startRound,
  applyDraw, buildDeck, removePairs, publicState, targetOf, GameError, DECK_TOTAL, MAX_ROUNDS };
