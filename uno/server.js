// UNO 線上對戰伺服器 — Node.js, 僅使用內建模組 (http/fs/path/crypto)
// 啟動: node server.js   (PORT 環境變數可指定埠號, 預設 8795)
// HOST 環境變數或 RENDER 環境存在時綁定 0.0.0.0, 否則綁定 127.0.0.1
// 匯出 createHandler() 可掛載到其他伺服器的子路徑 (client 使用相對路徑 fetch)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 常數 ----------
const COLORS = ['red', 'yellow', 'green', 'blue'];
const COLOR_NAMES = { red: '紅色', yellow: '黃色', green: '綠色', blue: '藍色' };
const MAX_PLAYERS = 8;
const MIN_PLAYERS = 2;
const HAND_SIZE = 7;
const MAX_ROUNDS = 5;
const MATCH_TARGET = 500; // 先到 500 分或打滿 5 回合, 比賽結束
const UNO_WINDOW_MS = 6000; // 打到剩 1 張後宣告 UNO 的時限
const AI_NAMES = ['AI 小紅', 'AI 阿黃', 'AI 綠豆', 'AI 藍波', 'AI 跳跳', 'AI 轉轉', 'AI 加二'];

let cardSeq = 0;
function makeCard(color, type, value) {
  return { id: 'c' + (++cardSeq), color: color || null, type, value: value == null ? null : value };
}
// 標準 108 張: 每色 0x1, 1-9 x2, Skip/Reverse/Draw Two x2; Wild x4, Wild Draw Four x4
function buildDeck() {
  const deck = [];
  for (const color of COLORS) {
    deck.push(makeCard(color, 'number', 0));
    for (let v = 1; v <= 9; v++) {
      deck.push(makeCard(color, 'number', v));
      deck.push(makeCard(color, 'number', v));
    }
    for (const type of ['skip', 'reverse', 'draw2']) {
      deck.push(makeCard(color, type));
      deck.push(makeCard(color, type));
    }
  }
  for (let i = 0; i < 4; i++) deck.push(makeCard(null, 'wild'));
  for (let i = 0; i < 4; i++) deck.push(makeCard(null, 'wild4'));
  return shuffle(deck);
}
const DECK_TOTAL = 108;
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function cardPoints(c) {
  if (c.type === 'number') return c.value;
  if (c.type === 'wild' || c.type === 'wild4') return 50;
  return 20; // skip / reverse / draw2
}
function cardName(c) {
  if (c.type === 'wild') return '萬用牌';
  if (c.type === 'wild4') return '萬用 +4 牌';
  const names = { skip: '跳過', reverse: '迴轉', draw2: '+2' };
  return COLOR_NAMES[c.color] + (c.type === 'number' ? ' ' + c.value : names[c.type]);
}
// 是否可出: 萬用牌永遠可出; 同色 / 同數字 / 同符號
function isPlayable(card, topCard, currentColor) {
  if (card.type === 'wild' || card.type === 'wild4') return true;
  if (card.color === currentColor) return true;
  if (card.type === 'number' && topCard.type === 'number' && card.value === topCard.value) return true;
  if (card.type !== 'number' && card.type === topCard.type) return true;
  return false;
}

// ---------- 房間 ----------
const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 200;
function randCode() {
  let c = '';
  for (let i = 0; i < 5; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return c;
}
function randHex(n) { return crypto.randomBytes(n).toString('hex'); }
function evictRooms() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > 2 * 60 * 60 * 1000) {
      clearRoomTimers(room);
      rooms.delete(code);
    }
  }
}
function clearRoomTimers(room) {
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  if (room.unoTimer) { clearTimeout(room.unoTimer); room.unoTimer = null; }
  for (const t of room.extraTimers || []) clearTimeout(t);
  room.extraTimers = [];
}
function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 80) room.log.splice(0, room.log.length - 80);
}
function newPlayer(name, isAI) {
  return {
    id: randHex(6), name, token: isAI ? null : randHex(16), isAI: !!isAI,
    score: 0, hand: [], lastSeen: Date.now(),
  };
}
function newRoom(hostName) {
  evictRooms();
  if (rooms.size >= MAX_ROOMS) return null;
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host], phase: 'lobby',
    deck: [], discard: [], currentColor: null, direction: 1, currentIdx: 0,
    drawPhase: null, // {playerId, cardId} 抽牌後可選擇出該張或結束回合
    pendingUno: null, // {playerId, deadline}
    round: 0, roundWinnerId: null, lastRoundPoints: 0,
    log: [], aiTimer: null, unoTimer: null, extraTimers: [],
    aiDelayMs: 800, unoWindowMs: UNO_WINDOW_MS,
    createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, hostName + ' 建立了房間');
  return { room, player: host };
}
function currentPlayer(room) { return room.players[room.currentIdx]; }
function topCard(room) { return room.discard[room.discard.length - 1] || null; }
function idxAfter(room, fromIdx, steps) {
  const n = room.players.length;
  return ((fromIdx + room.direction * steps) % n + n) % n;
}
function later(room, ms, fn) {
  const t = setTimeout(() => {
    room.extraTimers = (room.extraTimers || []).filter(x => x !== t);
    try { fn(); } catch (e) { console.error('timer error:', e); }
  }, ms);
  if (t.unref) t.unref();
  room.extraTimers.push(t);
  return t;
}

// ---------- 抽牌 / 洗牌 ----------
function drawOne(room) {
  if (room.deck.length === 0) {
    if (room.discard.length <= 1) return null; // 牌全在玩家手上
    const top = room.discard.pop();
    room.deck = shuffle(room.discard);
    room.discard = [top];
    log(room, '牌堆抽完了，把棄牌堆洗牌重新使用');
  }
  return room.deck.pop();
}
function drawCards(room, player, count) {
  let drawn = 0;
  for (let i = 0; i < count; i++) {
    const c = drawOne(room);
    if (!c) break;
    player.hand.push(c);
    drawn++;
  }
  return drawn;
}

// ---------- 回合流程 ----------
function startRound(room) {
  clearRoomTimers(room);
  room.deck = buildDeck();
  room.discard = [];
  room.direction = 1;
  room.drawPhase = null;
  room.pendingUno = null;
  room.roundWinnerId = null;
  room.lastRoundPoints = 0;
  for (const p of room.players) p.hand = room.deck.splice(0, HAND_SIZE);
  // 翻開第一張: 若非數字牌就放回牌堆重洗再翻 (簡化規則)
  const skipped = [];
  let starter = room.deck.pop();
  while (starter.type !== 'number') {
    skipped.push(starter);
    starter = room.deck.pop();
  }
  room.deck.push(...skipped);
  shuffle(room.deck);
  room.discard = [starter];
  room.currentColor = starter.color;
  room.currentIdx = (room.round - 1) % room.players.length; // 起始玩家輪替
  room.phase = 'playing';
  log(room, '第 ' + room.round + ' 回合開始！第一張是 ' + cardName(starter) +
    '，由 ' + currentPlayer(room).name + ' 先出牌');
  scheduleAI(room);
}
function startMatch(room) {
  for (const p of room.players) p.score = 0;
  room.round = 1;
  startRound(room);
}
function endRound(room, winner) {
  clearRoomTimers(room);
  room.pendingUno = null;
  room.drawPhase = null;
  let pts = 0;
  for (const p of room.players) {
    if (p.id === winner.id) continue;
    for (const c of p.hand) pts += cardPoints(c);
  }
  winner.score += pts;
  room.roundWinnerId = winner.id;
  room.lastRoundPoints = pts;
  log(room, '🎉 ' + winner.name + ' 出完手牌，贏得第 ' + room.round + ' 回合，得到 ' + pts + ' 分！');
  const reachedTarget = room.players.some(p => p.score >= MATCH_TARGET);
  room.phase = (room.round >= MAX_ROUNDS || reachedTarget) ? 'finished' : 'roundEnd';
  if (room.phase === 'finished') {
    const ranked = [...room.players].sort((a, b) => b.score - a.score);
    log(room, '🏆 比賽結束！冠軍：' + ranked[0].name + '（' + ranked[0].score + ' 分）');
  }
}
function advance(room, steps) {
  room.currentIdx = idxAfter(room, room.currentIdx, steps == null ? 1 : steps);
  room.drawPhase = null;
  scheduleAI(room);
}

class GameError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- UNO 宣告 ----------
function setPendingUno(room, player) {
  clearPendingUno(room);
  room.pendingUno = { playerId: player.id, deadline: Date.now() + room.unoWindowMs };
  room.unoTimer = setTimeout(() => {
    room.unoTimer = null;
    if (!room.pendingUno || room.pendingUno.playerId !== player.id) return;
    room.pendingUno = null;
    if (room.phase !== 'playing') return;
    const drawn = drawCards(room, player, 2);
    log(room, '⏰ ' + player.name + ' 忘了喊 UNO，罰抽 ' + drawn + ' 張牌！');
  }, room.unoWindowMs);
  if (room.unoTimer.unref) room.unoTimer.unref();
  // AI 行為: 本人通常會宣告; 其他 AI 有機會抓包
  if (player.isAI && Math.random() < 0.9) {
    later(room, 700 + crypto.randomInt(1300), () => {
      if (room.pendingUno && room.pendingUno.playerId === player.id) declareUno(room, player);
    });
  }
  for (const p of room.players) {
    if (!p.isAI || p.id === player.id) continue;
    if (Math.random() < 0.35) {
      later(room, 1200 + crypto.randomInt(2300), () => {
        if (room.pendingUno && room.pendingUno.playerId === player.id && room.phase === 'playing') {
          catchUno(room, p);
        }
      });
    }
  }
}
function clearPendingUno(room) {
  if (room.unoTimer) { clearTimeout(room.unoTimer); room.unoTimer = null; }
  room.pendingUno = null;
}
function declareUno(room, player) {
  if (!room.pendingUno || room.pendingUno.playerId !== player.id) {
    throw new GameError('現在不需要宣告 UNO');
  }
  clearPendingUno(room);
  log(room, '📣 ' + player.name + ' 大喊「UNO！」');
  return { ok: true };
}
function catchUno(room, player) {
  if (!room.pendingUno) throw new GameError('現在沒有人可以抓');
  if (room.pendingUno.playerId === player.id) throw new GameError('不能抓自己，請按 UNO 按鈕宣告');
  const target = room.players.find(p => p.id === room.pendingUno.playerId);
  clearPendingUno(room);
  const drawn = target ? drawCards(room, target, 2) : 0;
  log(room, '🫵 ' + player.name + ' 抓到了！' + (target ? target.name : '') +
    ' 沒喊 UNO，罰抽 ' + drawn + ' 張牌！');
  return { ok: true };
}

// ---------- 出牌 ----------
function mostCommonColor(hand) {
  const counts = { red: 0, yellow: 0, green: 0, blue: 0 };
  for (const c of hand) if (c.color) counts[c.color]++;
  let best = COLORS[crypto.randomInt(4)];
  for (const color of COLORS) if (counts[color] > counts[best]) best = color;
  return best;
}
function playCard(room, player, cardIndex, chosenColor) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= player.hand.length) {
    throw new GameError('手牌編號不正確');
  }
  const card = player.hand[cardIndex];
  if (room.drawPhase) {
    if (room.drawPhase.playerId !== player.id || room.drawPhase.cardId !== card.id) {
      throw new GameError('抽牌後只能出剛抽到的那張牌，或選擇結束回合');
    }
  }
  if (!isPlayable(card, topCard(room), room.currentColor)) {
    throw new GameError('這張牌不能出（要同色、同數字或同符號）');
  }
  const isWild = card.type === 'wild' || card.type === 'wild4';
  if (isWild && !COLORS.includes(chosenColor)) throw new GameError('請選擇要變成的顏色');

  player.hand.splice(cardIndex, 1);
  room.discard.push(card);
  room.currentColor = isWild ? chosenColor : card.color;
  room.drawPhase = null;
  log(room, player.name + ' 出了 ' + cardName(card) +
    (isWild ? '，指定 ' + COLOR_NAMES[chosenColor] : '') +
    '（剩 ' + player.hand.length + ' 張）');

  if (player.hand.length === 0) { endRound(room, player); return { ok: true }; }
  if (player.hand.length === 1) setPendingUno(room, player);

  const n = room.players.length;
  if (card.type === 'skip') {
    const skipped = room.players[idxAfter(room, room.currentIdx, 1)];
    log(room, '🚫 ' + skipped.name + ' 被跳過一回合');
    advance(room, 2);
  } else if (card.type === 'reverse') {
    room.direction *= -1;
    log(room, '🔄 方向迴轉！現在是' + (room.direction === 1 ? '順時針' : '逆時針'));
    advance(room, n === 2 ? 2 : 1); // 2 人時迴轉等同跳過
  } else if (card.type === 'draw2' || card.type === 'wild4') {
    const count = card.type === 'draw2' ? 2 : 4;
    const victim = room.players[idxAfter(room, room.currentIdx, 1)];
    const drawn = drawCards(room, victim, count);
    log(room, '😱 ' + victim.name + ' 抽 ' + drawn + ' 張牌並跳過一回合');
    advance(room, 2);
  } else {
    advance(room, 1);
  }
  return { ok: true };
}
function drawAction(room, player) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (room.drawPhase) throw new GameError('你已經抽過牌了，請出牌或結束回合');
  const card = drawOne(room);
  if (!card) {
    log(room, player.name + ' 無牌可抽，跳過回合');
    advance(room, 1);
    return { ok: true, drew: false };
  }
  player.hand.push(card);
  if (isPlayable(card, topCard(room), room.currentColor)) {
    room.drawPhase = { playerId: player.id, cardId: card.id };
    log(room, player.name + ' 抽了一張牌（可以選擇打出或結束回合）');
    scheduleAI(room);
    return { ok: true, drew: true, canPlayDrawn: true };
  }
  log(room, player.name + ' 抽了一張牌，無法出牌，回合結束');
  advance(room, 1);
  return { ok: true, drew: true, canPlayDrawn: false };
}
function passAction(room, player) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (!room.drawPhase || room.drawPhase.playerId !== player.id) {
    throw new GameError('現在不能結束回合（要先抽牌或出牌）');
  }
  log(room, player.name + ' 抽牌後選擇不出牌，回合結束');
  advance(room, 1);
  return { ok: true };
}

// ---------- AI ----------
function aiChoosePlay(room, ai) {
  const top = topCard(room);
  const legal = [];
  ai.hand.forEach((c, i) => { if (isPlayable(c, top, room.currentColor)) legal.push(i); });
  if (!legal.length) return -1;
  const next = room.players[idxAfter(room, room.currentIdx, 1)];
  const nextIsLeader = next.hand.length <= 2;
  let best = legal[0];
  let bestScore = -Infinity;
  for (const i of legal) {
    const c = ai.hand[i];
    let score = cardPoints(c) + crypto.randomInt(6);
    if (c.type === 'wild' || c.type === 'wild4') {
      // 萬用牌先留著, 手牌少時才用
      score -= ai.hand.length > 3 ? 45 : 5;
    }
    if ((c.type === 'draw2' || c.type === 'wild4' || c.type === 'skip') && nextIsLeader) score += 35;
    if (c.type === 'reverse' && nextIsLeader && room.players.length === 2) score += 35;
    if (c.color) {
      // 優先出自己手上最多的顏色, 之後比較好接
      score += ai.hand.filter(x => x.color === c.color).length * 2;
    }
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best;
}
function aiMove(room) {
  const ai = currentPlayer(room);
  if (!ai || !ai.isAI || room.phase !== 'playing') return;
  try {
    if (room.drawPhase && room.drawPhase.playerId === ai.id) {
      const idx = ai.hand.findIndex(c => c.id === room.drawPhase.cardId);
      if (idx >= 0 && isPlayable(ai.hand[idx], topCard(room), room.currentColor)) {
        playCard(room, ai, idx, mostCommonColor(ai.hand));
      } else {
        passAction(room, ai);
      }
      return;
    }
    const idx = aiChoosePlay(room, ai);
    if (idx < 0) drawAction(room, ai);
    else playCard(room, ai, idx, mostCommonColor(ai.hand));
  } catch (e) {
    console.error('AI 出牌失敗:', e.message);
    // 保底: 嘗試抽牌/結束回合避免卡死
    try {
      if (room.drawPhase && room.drawPhase.playerId === ai.id) passAction(room, ai);
      else drawAction(room, ai);
    } catch (e2) { console.error('AI 保底也失敗:', e2.message); }
  }
}
function scheduleAI(room) {
  if (room.phase !== 'playing' || room.aiTimer) return;
  const cur = currentPlayer(room);
  if (!cur || !cur.isAI) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiMove(room); } catch (e) { console.error('AI move error:', e); }
  }, room.aiDelayMs);
  if (room.aiTimer.unref) room.aiTimer.unref();
}

// ---------- 狀態序列化 (個人化: 只看得到自己的手牌) ----------
function publicState(room, you) {
  const now = Date.now();
  const top = topCard(room);
  const state = {
    roomCode: room.code,
    phase: room.phase,
    hostId: room.hostId,
    round: room.round,
    maxRounds: MAX_ROUNDS,
    matchTarget: MATCH_TARGET,
    roundWinnerId: room.roundWinnerId,
    lastRoundPoints: room.lastRoundPoints,
    players: room.players.map(p => ({
      id: p.id, name: p.name, score: p.score, isAI: p.isAI,
      isHost: p.id === room.hostId,
      online: p.isAI || (now - p.lastSeen < 10000),
      handCount: p.hand.length,
    })),
    topCard: top,
    currentColor: room.currentColor,
    direction: room.direction,
    deckCount: room.deck.length,
    discardCount: room.discard.length,
    currentPlayerId: room.phase === 'playing' ? currentPlayer(room).id : null,
    drawPhase: room.drawPhase ? { playerId: room.drawPhase.playerId } : null,
    pendingUno: room.pendingUno ? {
      playerId: room.pendingUno.playerId,
      msLeft: Math.max(0, room.pendingUno.deadline - now),
    } : null,
    log: room.log.slice(-40),
    you: null,
  };
  if (you) {
    const isCurrent = room.phase === 'playing' && currentPlayer(room).id === you.id;
    state.you = {
      playerId: you.id,
      isHost: you.id === room.hostId,
      isCurrent,
      hand: you.hand,
      playable: you.hand.map(c => {
        if (!isCurrent) return false;
        if (room.drawPhase) return room.drawPhase.cardId === c.id &&
          isPlayable(c, top, room.currentColor);
        return isPlayable(c, top, room.currentColor);
      }),
      canDraw: isCurrent && !room.drawPhase,
      canPass: isCurrent && !!room.drawPhase && room.drawPhase.playerId === you.id,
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
  return arr.length > 2400; // 輪詢型客戶端約 40 次/分鐘/人, 同 IP 多人遊玩需較高上限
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
  const p = room.players.find(pl => pl.token === token && !pl.isAI);
  if (!p) throw new GameError('身分驗證失敗，請重新加入房間', 401);
  p.lastSeen = Date.now();
  room.lastActivity = Date.now();
  return p;
}

function createHandler() {
  return async (req, res) => {
    try {
      const ip = clientIp(req) || 'unknown';
      if (rateLimited(ip)) return sendJson(res, 429, { error: '請求太頻繁，請稍後再試' });
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/') {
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

      const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|start|play|draw|pass|uno|catch|next-round|rematch|state)$/);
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
          if (room.players.length >= MAX_PLAYERS) return sendJson(res, 400, { error: '房間已滿（最多 8 人）' });
          const p = newPlayer(cleanNickname(body.nickname), false);
          room.players.push(p);
          log(room, p.name + ' 加入了房間');
          return sendJson(res, 200, { playerId: p.id, token: p.token });
        }
        const player = authPlayer(room, body.token || '');
        if (action === 'ai') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
          if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
          if (room.players.length >= MAX_PLAYERS) throw new GameError('房間已滿（最多 8 人）');
          const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 玩家', true);
          room.players.push(ai);
          log(room, ai.name + ' 加入了房間');
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'start') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
          if (room.players.length < MIN_PLAYERS) throw new GameError('至少需要 2 位玩家（含 AI）才能開始');
          startMatch(room);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'play') {
          playCard(room, player, body.cardIndex, body.color);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'draw') return sendJson(res, 200, drawAction(room, player));
        if (action === 'pass') return sendJson(res, 200, passAction(room, player));
        if (action === 'uno') return sendJson(res, 200, declareUno(room, player));
        if (action === 'catch') return sendJson(res, 200, catchUno(room, player));
        if (action === 'next-round') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以開始下一回合', 403);
          if (room.phase !== 'roundEnd') throw new GameError('目前不在回合結束階段');
          room.round++;
          startRound(room);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'rematch') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以重開比賽', 403);
          clearRoomTimers(room);
          room.phase = 'lobby';
          room.deck = []; room.discard = []; room.currentColor = null;
          room.direction = 1; room.drawPhase = null; room.pendingUno = null;
          room.round = 0; room.roundWinnerId = null; room.lastRoundPoints = 0;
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
  };
}

const server = http.createServer(createHandler());
const PORT = Number(process.env.PORT) || 8795;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('UNO 線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}
module.exports = {
  createHandler, server, rooms, newRoom, newPlayer, startMatch, startRound,
  playCard, drawAction, passAction, declareUno, catchUno,
  buildDeck, isPlayable, cardPoints, cardName, publicState, GameError,
  COLORS, COLOR_NAMES, DECK_TOTAL, MAX_ROUNDS, MATCH_TARGET, UNO_WINDOW_MS,
};
