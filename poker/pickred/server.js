// 撿紅點 (Pick Red) 線上對戰伺服器 — Node.js, 僅使用內建模組
// 模組合約: module.exports = { createHandler }; handler 服務 GET / -> client.html, API /api/... (url 已去除掛載前綴)
// 直接執行: node server.js (PORT 預設 8803; HOST/RENDER 存在時綁 0.0.0.0, 否則 127.0.0.1)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 牌與規則 ----------
const SUITS = ['♠', '♥', '♦', '♣']; // 1,2 為紅色
const RANK_NAMES = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
const rankName = r => RANK_NAMES[r] || String(r);
const isRed = c => c.suit === 1 || c.suit === 2;
function points(c) {
  if (!isRed(c)) return 0;
  if (c.rank === 1) return 20;
  if (c.rank >= 10) return 10;
  return c.rank;
}
// 配對: A-9 兩張相加=10; 10/J/Q/K 只能配相同點數
function matches(a, b) {
  if (a.rank <= 9 && b.rank <= 9) return a.rank + b.rank === 10;
  return a.rank === b.rank;
}
function buildDeck() {
  const deck = [];
  for (let s = 0; s < 4; s++) for (let r = 1; r <= 13; r++)
    deck.push({ id: s + '-' + r, suit: s, rank: r });
  return shuffle(deck);
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const cardName = c => SUITS[c.suit] + rankName(c.rank);
// 發牌: 桌面 4 張, 牌堆 24 張; 手牌 2人12/3人8/4人6 (回合總數=牌堆張數, 恰好翻完)
const HAND_SIZES = { 2: 12, 3: 8, 4: 6 };
const TABLE_SIZE = 4, MAX_ROUNDS = 3;
const AI_NAMES = ['AI 紅點俠', 'AI 撿撿', 'AI 阿紅'];

class GameError extends Error { constructor(msg) { super(msg); this.status = 400; } }

// ---------- 房間 ----------
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  let code;
  do { code = Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
function createRoom(nickname) {
  const room = {
    code: newCode(), phase: 'lobby', players: [], hostId: null,
    round: 0, turnIdx: 0, starterIdx: 0, turnPhase: 'play',
    table: [], deck: [], pendingFlip: null, log: [], winners: [],
    lastActive: Date.now(), aiTimer: null, version: 0,
  };
  const p = addPlayer(room, nickname, false);
  room.hostId = p.id;
  rooms.set(room.code, room);
  return { room, player: p };
}
function addPlayer(room, nickname, isAI) {
  const p = {
    id: crypto.randomUUID(), token: crypto.randomUUID(),
    name: String(nickname || '玩家').slice(0, 12) || '玩家', isAI: !!isAI,
    hand: [], captured: [], roundScore: 0, totalScore: 0, lastSeen: Date.now(),
  };
  room.players.push(p);
  return p;
}
function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 24) room.log.shift();
}
function currentPlayer(room) { return room.players[room.turnIdx]; }

function startRound(room) {
  const deck = buildDeck();
  const n = room.players.length;
  for (const p of room.players) { p.hand = deck.splice(0, HAND_SIZES[n]); p.captured = []; p.roundScore = 0; }
  room.table = deck.splice(0, TABLE_SIZE);
  room.deck = deck;
  room.pendingFlip = null;
  room.turnPhase = 'play';
  room.turnIdx = room.starterIdx % n;
  room.phase = 'playing';
  log(room, '第 ' + room.round + ' 局開始！桌面 ' + TABLE_SIZE + ' 張，每人手牌 ' + HAND_SIZES[n] + ' 張，由 ' + currentPlayer(room).name + ' 先出');
  scheduleAI(room);
}
function startMatch(room) {
  for (const p of room.players) p.totalScore = 0;
  room.round = 1; room.starterIdx = 0; room.winners = [];
  startRound(room);
}
function capture(room, player, a, b, via) {
  player.captured.push(a, b);
  const pts = points(a) + points(b);
  player.roundScore += pts;
  log(room, player.name + via + '撿走 ' + cardName(a) + ' + ' + cardName(b) + (pts ? '（+' + pts + ' 分）' : '（0 分）'));
}
function endTurn(room) {
  room.pendingFlip = null;
  room.turnPhase = 'play';
  const allHandsEmpty = room.players.every(p => p.hand.length === 0);
  if (allHandsEmpty && room.deck.length === 0) return endRound(room);
  room.turnIdx = (room.turnIdx + 1) % room.players.length;
  // 手牌已空者跳過 (理論上同時耗盡, 保險)
  let guard = 0;
  while (currentPlayer(room).hand.length === 0 && guard++ < 8)
    room.turnIdx = (room.turnIdx + 1) % room.players.length;
  scheduleAI(room);
}
function endRound(room) {
  for (const p of room.players) p.totalScore += p.roundScore;
  const best = Math.max(...room.players.map(p => p.roundScore));
  const roundWinners = room.players.filter(p => p.roundScore === best).map(p => p.name);
  log(room, '第 ' + room.round + ' 局結束，本局最高分 ' + best + ' 分：' + roundWinners.join('、') +
    (room.table.length ? '（桌面剩 ' + room.table.length + ' 張不計分）' : ''));
  if (room.round >= MAX_ROUNDS) {
    room.phase = 'finished';
    const bestTotal = Math.max(...room.players.map(p => p.totalScore));
    room.winners = room.players.filter(p => p.totalScore === bestTotal).map(p => p.name);
    log(room, '三局結束！總冠軍：' + room.winners.join('、') + '（' + bestTotal + ' 分）');
  } else {
    room.phase = 'roundEnd';
  }
}
// 翻牌階段: 自動翻牌堆頂; 多個配對目標時等待玩家選擇
function flipPhase(room) {
  const player = currentPlayer(room);
  if (room.deck.length === 0) return endTurn(room);
  const flip = room.deck.pop();
  const targets = room.table.filter(t => matches(flip, t));
  if (targets.length === 0) {
    room.table.push(flip);
    log(room, player.name + ' 翻出 ' + cardName(flip) + '，沒得撿，放到桌面');
    return endTurn(room);
  }
  if (targets.length === 1) {
    room.table = room.table.filter(t => t.id !== targets[0].id);
    capture(room, player, flip, targets[0], ' 翻牌');
    return endTurn(room);
  }
  room.pendingFlip = flip;
  room.turnPhase = 'flipChoice';
  log(room, player.name + ' 翻出 ' + cardName(flip) + '，有多張可配，請選擇要撿哪一張');
  scheduleAI(room);
}
function doPlay(room, player, cardId, targetId) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始');
  if (currentPlayer(room) !== player) throw new GameError('還沒輪到你');
  if (room.turnPhase !== 'play') throw new GameError('請先完成翻牌選擇');
  const idx = player.hand.findIndex(c => c.id === cardId);
  if (idx < 0) throw new GameError('你沒有這張牌');
  const card = player.hand[idx];
  const targets = room.table.filter(t => matches(card, t));
  if (targets.length > 0) {
    if (!targetId) throw new GameError('這張牌可以撿，請選擇桌面上要配對的牌');
    const target = targets.find(t => t.id === targetId);
    if (!target) throw new GameError('這兩張牌不能配對');
    player.hand.splice(idx, 1);
    room.table = room.table.filter(t => t.id !== target.id);
    capture(room, player, card, target, ' 出牌');
  } else {
    if (targetId) throw new GameError('這兩張牌不能配對');
    player.hand.splice(idx, 1);
    room.table.push(card);
    log(room, player.name + ' 打出 ' + cardName(card) + '，沒得撿，留在桌面');
  }
  room.version++;
  flipPhase(room);
}
function doFlipChoice(room, player, targetId) {
  if (room.phase !== 'playing' || room.turnPhase !== 'flipChoice' || !room.pendingFlip)
    throw new GameError('現在不是翻牌選擇階段');
  if (currentPlayer(room) !== player) throw new GameError('還沒輪到你');
  const target = room.table.find(t => t.id === targetId);
  if (!target || !matches(room.pendingFlip, target)) throw new GameError('這兩張牌不能配對');
  const flip = room.pendingFlip;
  room.table = room.table.filter(t => t.id !== target.id);
  capture(room, player, flip, target, ' 翻牌');
  room.version++;
  endTurn(room);
}

// ---------- AI ----------
function aiPlay(room, player) {
  let best = null;
  for (const card of player.hand) {
    const targets = room.table.filter(t => matches(card, t));
    if (targets.length) {
      for (const t of targets) {
        // 撿到的分數為主; 額外獎勵撿走紅A/紅人頭 (避免留給別人)
        let score = points(card) + points(t) + (points(t) >= 10 ? 3 : 0);
        if (!best || score > best.score) best = { card, target: t, score };
      }
    } else {
      // 沒得撿: 盡量丟黑牌/低分牌, 避免把紅分牌留在桌面送人
      const score = -points(card) * 2 - (isRed(card) ? 1 : 0);
      if (!best || score > best.score) best = { card, target: null, score };
    }
  }
  doPlay(room, player, best.card.id, best.target ? best.target.id : null);
}
function aiFlipChoice(room, player) {
  const targets = room.table.filter(t => matches(room.pendingFlip, t));
  targets.sort((a, b) => points(b) - points(a));
  doFlipChoice(room, player, targets[0].id);
}
function scheduleAI(room) {
  if (room.phase !== 'playing') return;
  const p = currentPlayer(room);
  if (!p || !p.isAI) return;
  clearTimeout(room.aiTimer);
  const v = room.version;
  room.aiTimer = setTimeout(() => {
    if (room.phase !== 'playing' || currentPlayer(room) !== p) return;
    try {
      if (room.turnPhase === 'flipChoice') aiFlipChoice(room, p);
      else aiPlay(room, p);
    } catch (e) { /* AI 不應出錯; 忽略避免卡死 */ }
  }, 750);
  if (room.aiTimer.unref) room.aiTimer.unref();
}

// ---------- 狀態 ----------
function publicState(room, me) {
  return {
    code: room.code, phase: room.phase, round: room.round, maxRounds: MAX_ROUNDS,
    turnPhase: room.turnPhase, hostId: room.hostId, yourId: me ? me.id : null,
    currentPlayerId: room.phase === 'playing' ? currentPlayer(room).id : null,
    table: room.table, deckCount: room.deck.length,
    pendingFlip: room.pendingFlip,
    pendingTargets: room.pendingFlip ? room.table.filter(t => matches(room.pendingFlip, t)).map(t => t.id) : [],
    players: room.players.map(p => ({
      id: p.id, name: p.name, isAI: p.isAI, handCount: p.hand.length,
      capturedCount: p.captured.length, roundScore: p.roundScore, totalScore: p.totalScore,
    })),
    yourHand: me ? me.hand : [],
    yourCaptured: me ? me.captured : [],
    log: room.log.slice(-20), winners: room.winners,
  };
}

// ---------- HTTP ----------
const clientHTML = fs.readFileSync(path.join(__dirname, 'client.html'));
const rateMap = new Map();
function rateLimited(ip) {
  const now = Date.now();
  let e = rateMap.get(ip);
  if (!e || now - e.start > 60000) { e = { start: now, count: 0 }; rateMap.set(ip, e); }
  return ++e.count > 2400;
}
function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 16384) { reject(new GameError('請求過大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); }
      catch { reject(new GameError('格式錯誤')); }
    });
    req.on('error', reject);
  });
}
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) if (now - room.lastActive > 2 * 3600 * 1000) rooms.delete(code);
}, 600000).unref();

function createHandler() {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && parts.length === 0) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(clientHTML);
      }
      if (parts[0] !== 'api') return sendJSON(res, 404, { error: '找不到頁面' });
      if (rateLimited(clientIp(req) || '?')) return sendJSON(res, 429, { error: '請求太頻繁' });
      // POST /api/rooms
      if (req.method === 'POST' && parts.length === 2 && parts[1] === 'rooms') {
        const body = await readBody(req);
        const { room, player } = createRoom(body.nickname);
        return sendJSON(res, 200, { roomCode: room.code, playerId: player.id, token: player.token });
      }
      // /api/rooms/:code/...
      if (parts.length === 4 && parts[1] === 'rooms') {
        const room = rooms.get(parts[2].toUpperCase());
        if (!room) return sendJSON(res, 404, { error: '找不到這個房間' });
        room.lastActive = Date.now();
        const action = parts[3];
        if (req.method === 'GET' && action === 'state') {
          const me = room.players.find(p => p.token === url.searchParams.get('token'));
          if (!me) return sendJSON(res, 403, { error: '身分驗證失敗' });
          me.lastSeen = Date.now();
          return sendJSON(res, 200, publicState(room, me));
        }
        if (req.method !== 'POST') return sendJSON(res, 404, { error: '找不到頁面' });
        const body = await readBody(req);
        if (action === 'join') {
          // 暱稱回收: 同名真人玩家離線逾 30 秒時, 用原暱稱重新加入即可回到座位
          const reclaimName = String(body.nickname || '玩家').slice(0, 12) || '玩家';
          const reclaim = room.players.find(p => !p.isAI && p.name === reclaimName && (!p.lastSeen || Date.now() - p.lastSeen > 30000));
          if (reclaim) {
            reclaim.lastSeen = Date.now();
            log(room, reclaim.name + ' 重新連線回到座位');
            return sendJSON(res, 200, { roomCode: room.code, playerId: reclaim.id, token: reclaim.token, rejoined: true });
          }
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
          if (room.players.length >= 4) throw new GameError('房間已滿 (最多 4 人)');
          const p = addPlayer(room, body.nickname, false);
          log(room, p.name + ' 加入房間');
          return sendJSON(res, 200, { roomCode: room.code, playerId: p.id, token: p.token });
        }
        const me = room.players.find(p => p.token === body.token);
        if (!me) return sendJSON(res, 403, { error: '身分驗證失敗' });
        me.lastSeen = Date.now();
        const isHost = me.id === room.hostId;
        if (action === 'ai') {
          if (!isHost) throw new GameError('只有房主可以加 AI');
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
          if (room.players.length >= 4) throw new GameError('房間已滿 (最多 4 人)');
          const used = room.players.filter(p => p.isAI).length;
          const p = addPlayer(room, AI_NAMES[used % AI_NAMES.length], true);
          log(room, p.name + ' 加入房間');
        } else if (action === 'start') {
          if (!isHost) throw new GameError('只有房主可以開始遊戲');
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
          if (room.players.length < 2) throw new GameError('至少需要 2 位玩家 (可以加 AI 補位)');
          startMatch(room);
        } else if (action === 'play') {
          doPlay(room, me, body.cardId, body.targetId || null);
        } else if (action === 'flip') {
          doFlipChoice(room, me, body.targetId);
        } else if (action === 'next-round') {
          if (!isHost) throw new GameError('只有房主可以開始下一局');
          if (room.phase !== 'roundEnd') throw new GameError('現在不能開始下一局');
          room.round++; room.starterIdx++;
          startRound(room);
        } else if (action === 'rematch') {
          if (!isHost) throw new GameError('只有房主可以再來一場');
          if (room.phase !== 'finished' && room.phase !== 'roundEnd') throw new GameError('遊戲還沒結束');
          startMatch(room);
        } else return sendJSON(res, 404, { error: '找不到頁面' });
        return sendJSON(res, 200, publicState(room, me));
      }
      return sendJSON(res, 404, { error: '找不到頁面' });
    } catch (e) {
      sendJSON(res, e.status || 500, { error: e.message || '伺服器錯誤' });
    }
  };
}

if (require.main === module) {
  const port = process.env.PORT || 8803;
  const host = (process.env.HOST || process.env.RENDER) ? '0.0.0.0' : '127.0.0.1';
  http.createServer(createHandler()).listen(port, host, () =>
    console.log('撿紅點伺服器 http://' + host + ':' + port));
}
module.exports = { createHandler, matches, points, buildDeck, isRed, HAND_SIZES };
