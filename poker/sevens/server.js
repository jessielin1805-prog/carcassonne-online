// 排七 (Sevens) 線上對戰伺服器 — Node.js, 僅使用內建模組 (http/fs/path/crypto)
// 模組契約: module.exports = { createHandler } — 可掛載於路徑前綴下 (傳入的 url 已去除前綴)
// 直接啟動: node server.js (PORT 預設 8804; HOST/RENDER 時綁 0.0.0.0, 否則 127.0.0.1)
//
// 規則 (台灣常見玩法, 簡化處見 README):
// - 2-4 人, 52 張平均發完 (2人26/26, 3人17/17/18, 4人13)
// - 持 ♣7 者先出, 且第一張必須出 ♣7 開局
// - 四花色各一列: 7 開列, 之後只能往上 (8..K) 或往下 (6..A) 接相鄰點數
// - 輪到時出一張合法牌, 或「蓋牌」: 選一張手牌蓋掉 (移出手牌, 結算每張扣 2 分)
//   * 有合法牌可出時主動蓋牌 = 策略性蓋牌, 每局最多 3 次
//   * 無合法牌可出時必須蓋牌, 不受 3 次限制 (避免卡死)
// - 有人出完手牌 (蓋掉的不算) 該局結束; 若全員手牌皆空 (全靠蓋牌), 以罰分最低者為該局勝者
// - 結算: 非勝者扣 (剩餘手牌 + 2×蓋牌) 分, 勝者得到其他人扣分總和
// - 共 3 局累計排名
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SUITS = ['S', 'H', 'D', 'C'];
const SUIT_NAMES = { S: '黑桃', H: '紅心', D: '方塊', C: '梅花' };
const SUIT_SYMBOLS = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RANK_NAMES = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
const MAX_ROUNDS = 3;
const STRATEGIC_PASS_LIMIT = 3;
const AI_NAMES = ['AI 阿七', 'AI 排排', 'AI 接龍俠'];
const rankName = r => RANK_NAMES[r] || String(r);
const cardId = c => c.suit + c.rank;
const cardName = c => SUIT_SYMBOLS[c.suit] + rankName(c.rank);

class GameError extends Error {
  constructor(message, status) { super(message); this.status = status || 400; }
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function buildDeck() {
  const deck = [];
  for (const suit of SUITS) for (let rank = 1; rank <= 13; rank++) deck.push({ suit, rank });
  return shuffle(deck);
}
function sortHand(hand) {
  const order = { S: 0, H: 1, D: 2, C: 3 };
  hand.sort((a, b) => order[a.suit] - order[b.suit] || a.rank - b.rank);
  return hand;
}

// ---------- 棋盤/合法性 ----------
// board: { S:{lo,hi}|null, H:..., D:..., C:... } 已開列的花色記錄已放範圍 [lo,hi]
function emptyBoard() { return { S: null, H: null, D: null, C: null }; }
function boardIsEmpty(board) { return SUITS.every(s => !board[s]); }
function isLegalCard(board, card) {
  if (boardIsEmpty(board)) return card.suit === 'C' && card.rank === 7; // 第一張必須 ♣7
  const row = board[card.suit];
  if (!row) return card.rank === 7; // 未開列: 只能用 7 開
  return card.rank === row.lo - 1 || card.rank === row.hi + 1; // 相鄰延伸
}
function legalCardsFor(hand, board) { return hand.filter(c => isLegalCard(board, c)); }
function placeOnBoard(board, card) {
  const row = board[card.suit];
  if (!row) board[card.suit] = { lo: 7, hi: 7 };
  else if (card.rank === row.lo - 1) row.lo = card.rank;
  else if (card.rank === row.hi + 1) row.hi = card.rank;
  else throw new GameError('這張牌不能接在這裡');
}
function placedCards(board) {
  const out = [];
  for (const suit of SUITS) {
    const row = board[suit];
    if (row) for (let r = row.lo; r <= row.hi; r++) out.push({ suit, rank: r });
  }
  return out;
}
const penaltyOf = p => p.hand.length + 2 * p.covered.length;

// ---------- 房間 ----------
const rooms = new Map();
function newPlayer(name, isAI) {
  return {
    id: crypto.randomBytes(6).toString('hex'),
    token: isAI ? null : crypto.randomBytes(16).toString('hex'),
    name, isAI: !!isAI,
    hand: [], covered: [], passCount: 0, score: 0,
    lastSeen: Date.now(),
  };
}
function newRoom(hostName) {
  if (rooms.size >= 500) return null;
  let code;
  do {
    code = Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
  } while (rooms.has(code));
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host],
    phase: 'lobby', // lobby | playing | roundEnd | finished
    round: 0, board: emptyBoard(), currentIdx: 0,
    log: [], lastRound: null, ranking: null,
    aiTimer: null, lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, host.name + ' 建立了房間');
  return { room, player: host };
}
function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 30) room.log.splice(0, room.log.length - 30);
}
const currentPlayer = room => room.players[room.currentIdx];

function startMatch(room) {
  for (const p of room.players) p.score = 0;
  room.round = 1;
  room.ranking = null;
  startRound(room);
}
function startRound(room) {
  const deck = buildDeck();
  const n = room.players.length;
  room.players.forEach((p, i) => {
    p.hand = []; p.covered = []; p.passCount = 0;
  });
  deck.forEach((card, i) => room.players[i % n].hand.push(card));
  // 輪流發牌自動達成: 2人26/26, 3人18/17/17, 4人13
  for (const p of room.players) sortHand(p.hand);
  room.board = emptyBoard();
  room.lastRound = null;
  room.phase = 'playing';
  room.currentIdx = room.players.findIndex(p => p.hand.some(c => c.suit === 'C' && c.rank === 7));
  log(room, '第 ' + room.round + ' 局開始！' + currentPlayer(room).name + ' 持有 ♣7，先出牌');
  scheduleAI(room);
}

function endRound(room, winner) {
  const results = room.players.map(p => ({
    playerId: p.id, name: p.name,
    handLeft: p.hand.length, covered: p.covered.length,
    penalty: penaltyOf(p), delta: 0,
  }));
  let gain = 0;
  for (const r of results) {
    if (r.playerId !== winner.id) { r.delta = -r.penalty; gain += r.penalty; }
  }
  const wr = results.find(r => r.playerId === winner.id);
  wr.delta = gain;
  for (const p of room.players) p.score += results.find(r => r.playerId === p.id).delta;
  room.lastRound = { round: room.round, winnerId: winner.id, winnerName: winner.name, results };
  log(room, '🏆 ' + winner.name + ' 贏得第 ' + room.round + ' 局，得到 ' + gain + ' 分');
  if (room.round >= MAX_ROUNDS) {
    room.phase = 'finished';
    room.ranking = [...room.players]
      .sort((a, b) => b.score - a.score)
      .map(p => ({ playerId: p.id, name: p.name, score: p.score }));
    log(room, '比賽結束！冠軍是 ' + room.ranking[0].name + '（' + room.ranking[0].score + ' 分）');
  } else {
    room.phase = 'roundEnd';
  }
}

function advanceTurn(room) {
  // 跳過手牌已空的玩家
  for (let step = 0; step < room.players.length; step++) {
    room.currentIdx = (room.currentIdx + 1) % room.players.length;
    if (currentPlayer(room).hand.length > 0) return;
  }
}

// action: { type:'play'|'pass', cardId }
function applyAction(room, player, action) {
  if (room.phase !== 'playing') throw new GameError('目前不在出牌階段');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (!action || (action.type !== 'play' && action.type !== 'pass')) throw new GameError('動作格式錯誤');
  const idx = player.hand.findIndex(c => cardId(c) === action.cardId);
  if (idx < 0) throw new GameError('你手上沒有這張牌');
  const card = player.hand[idx];
  const legal = legalCardsFor(player.hand, room.board);

  if (action.type === 'play') {
    if (!isLegalCard(room.board, card)) {
      throw new GameError(boardIsEmpty(room.board)
        ? '第一張必須出 ♣7'
        : cardName(card) + ' 不能接：只能出 7 開列，或接在已放範圍的兩端');
    }
    player.hand.splice(idx, 1);
    placeOnBoard(room.board, card);
    log(room, player.name + ' 出了 ' + cardName(card) + (card.rank === 7 ? '，開了' + SUIT_NAMES[card.suit] + '列！' : ''));
    if (player.hand.length === 0) { endRound(room, player); return; }
  } else { // pass = 蓋牌
    if (legal.length > 0 && player.passCount >= STRATEGIC_PASS_LIMIT) {
      throw new GameError('策略性蓋牌已達上限 ' + STRATEGIC_PASS_LIMIT + ' 次，有合法牌必須出');
    }
    player.hand.splice(idx, 1);
    player.covered.push(card);
    player.passCount++;
    log(room, player.name + (legal.length > 0 ? ' 選擇蓋一張牌（策略性蓋牌 ' + player.passCount + '/' + STRATEGIC_PASS_LIMIT + '）' : ' 無牌可接，蓋一張牌'));
    if (room.players.every(p => p.hand.length === 0)) {
      // 全員靠蓋牌清空: 罰分最低者勝 (同分取座位順序在前者)
      const winner = [...room.players].sort((a, b) => penaltyOf(a) - penaltyOf(b))[0];
      endRound(room, winner);
      return;
    }
  }
  advanceTurn(room);
  scheduleAI(room);
}

// ---------- AI ----------
function aiChooseCover(player, board) {
  // 蓋掉最孤立、最難接的牌: 未開列花色、離 7 越遠越優先; 盡量不蓋 7
  let best = null, bestScore = -Infinity;
  for (const c of player.hand) {
    let s = Math.abs(c.rank - 7) * 2;
    if (!board[c.suit]) s += 6;               // 花色未開, 更難等
    if (c.rank === 7) s -= 100;               // 7 是開列鑰匙, 不蓋
    if (c.rank === 1 || c.rank === 13) s += 3; // 極端牌要等整列接完
    // 手上有同花色相鄰牌串的, 保留價值高
    const mates = player.hand.filter(o => o.suit === c.suit && Math.abs(o.rank - c.rank) === 1).length;
    s -= mates * 4;
    if (s > bestScore) { bestScore = s; best = c; }
  }
  return best;
}
function aiScorePlay(player, board, card) {
  let s = 0;
  const holds = (suit, rank) => player.hand.some(c => c.suit === suit && c.rank === rank);
  if (card.rank === 7 && !board[card.suit]) {
    // 開列: 自己握有越多該花色、尤其 6/8, 越值得開
    const own = player.hand.filter(c => c.suit === card.suit).length;
    s += own * 3;
    if (holds(card.suit, 6)) s += 4;
    if (holds(card.suit, 8)) s += 4;
    if (own <= 2) s -= 8; // 開了等於幫別人開路
  } else {
    // 延伸: 若自己握有下一張, 連續出牌價值高
    const dir = card.rank < 7 ? -1 : 1;
    let chain = 0, r = card.rank + dir;
    while (r >= 1 && r <= 13 && holds(card.suit, r)) { chain++; r += dir; }
    s += chain * 5;
    // 出極端牌 (A/K) 直接清掉難牌
    if (card.rank === 1 || card.rank === 13) s += 3;
    // 離 7 越遠的牌越難等到機會, 能出就出
    s += Math.abs(card.rank - 7);
  }
  return s;
}
function aiTakeTurn(room) {
  const player = currentPlayer(room);
  if (!player.isAI || room.phase !== 'playing') return;
  const legal = legalCardsFor(player.hand, room.board);
  if (legal.length === 0) {
    applyAction(room, player, { type: 'pass', cardId: cardId(aiChooseCover(player, room.board)) });
    return;
  }
  const scored = legal.map(c => ({ c, s: aiScorePlay(player, room.board, c) }))
    .sort((a, b) => b.s - a.s);
  const best = scored[0];
  // 策略性蓋牌: 唯一能出的是幫別人開路的 7 (自己該花色很少), 且還能蓋, 就先蓋一張孤牌等時機
  const onlyBadSevens = scored.every(({ c }) =>
    c.rank === 7 && !room.board[c.suit] &&
    player.hand.filter(o => o.suit === c.suit).length <= 2);
  if (onlyBadSevens && player.passCount < STRATEGIC_PASS_LIMIT &&
      player.hand.length > 6 && !boardIsEmpty(room.board)) {
    applyAction(room, player, { type: 'pass', cardId: cardId(aiChooseCover(player, room.board)) });
    return;
  }
  applyAction(room, player, { type: 'play', cardId: cardId(best.c) });
}
function scheduleAI(room) {
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  if (room.phase !== 'playing') return;
  if (!currentPlayer(room).isAI) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiTakeTurn(room); } catch (e) { console.error('AI 出錯:', e.message); }
  }, 650);
  if (room.aiTimer.unref) room.aiTimer.unref();
}

// ---------- 狀態 ----------
function publicState(room, you) {
  const isCurrent = room.phase === 'playing' && currentPlayer(room).id === you.id;
  const legal = isCurrent ? legalCardsFor(you.hand, room.board) : [];
  return {
    roomCode: room.code,
    phase: room.phase,
    round: room.round,
    maxRounds: MAX_ROUNDS,
    hostId: room.hostId,
    youId: you.id,
    currentPlayerId: room.phase === 'playing' ? currentPlayer(room).id : null,
    board: SUITS.map(suit => ({
      suit, symbol: SUIT_SYMBOLS[suit], name: SUIT_NAMES[suit],
      lo: room.board[suit] ? room.board[suit].lo : null,
      hi: room.board[suit] ? room.board[suit].hi : null,
    })),
    placed: placedCards(room.board),
    players: room.players.map(p => ({
      id: p.id, name: p.name, isAI: p.isAI, isHost: p.id === room.hostId,
      handCount: p.hand.length, coveredCount: p.covered.length,
      passCount: p.passCount, score: p.score,
    })),
    you: {
      hand: you.hand,
      legalCardIds: legal.map(cardId),
      isCurrent,
      canStrategicPass: isCurrent && legal.length > 0 && you.passCount < STRATEGIC_PASS_LIMIT,
      mustCover: isCurrent && legal.length === 0,
      passCount: you.passCount,
      passLimit: STRATEGIC_PASS_LIMIT,
    },
    lastRound: room.lastRound,
    ranking: room.ranking,
    log: room.log.slice(-20),
  };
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
const cleanNickname = n => String(n || '').trim().slice(0, 12) || '玩家';
function authPlayer(room, token) {
  const p = room.players.find(pl => pl.token && pl.token === token);
  if (!p) throw new GameError('身分驗證失敗，請重新加入房間', 401);
  p.lastSeen = Date.now();
  room.lastActivity = Date.now();
  return p;
}
// 閒置房間清除
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, room] of rooms) {
    if (room.lastActivity < cutoff) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

async function handle(req, res) {
  try {
    const ip = clientIp(req) || 'unknown';
    if (rateLimited(ip)) return sendJson(res, 429, { error: '請求太頻繁，請稍後再試' });
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(clientHtml);
    }
    if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, { ok: true, game: 'poker-sevens' });

    if (req.method === 'POST' && pathname === '/api/rooms') {
      const body = await readBody(req);
      const created = newRoom(cleanNickname(body.nickname));
      if (!created) return sendJson(res, 503, { error: '房間數量已達上限，請稍後再試' });
      return sendJson(res, 200, { roomCode: created.room.code, playerId: created.player.id, token: created.player.token });
    }

    const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|start|play|next-round|rematch|state)$/);
    if (m) {
      const room = rooms.get(m[1].toUpperCase());
      const action = m[2];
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
        if (room.players.length >= 4) return sendJson(res, 400, { error: '房間已滿（最多 4 人）' });
        const p = newPlayer(cleanNickname(body.nickname), false);
        room.players.push(p);
        log(room, p.name + ' 加入了房間');
        return sendJson(res, 200, { playerId: p.id, token: p.token });
      }
      const player = authPlayer(room, body.token || '');
      if (action === 'ai') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
        if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
        const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 玩家', true);
        room.players.push(ai);
        log(room, ai.name + ' 加入了房間');
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'start') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
        if (room.players.length < 2) throw new GameError('至少需要 2 位玩家（含 AI）才能開始');
        startMatch(room);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'play') {
        applyAction(room, player, { type: body.type, cardId: body.cardId });
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'next-round') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始下一局', 403);
        if (room.phase !== 'roundEnd') throw new GameError('目前不在局間階段');
        room.round++;
        startRound(room);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'rematch') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以重開比賽', 403);
        if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
        room.phase = 'lobby';
        room.board = emptyBoard(); room.round = 0;
        room.lastRound = null; room.ranking = null;
        for (const p of room.players) { p.score = 0; p.hand = []; p.covered = []; p.passCount = 0; }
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

const PORT = Number(process.env.PORT) || 8804;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  http.createServer(handle).listen(PORT, HOST, () => {
    console.log('排七線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}
module.exports = { createHandler, rooms, newRoom, newPlayer, startMatch, startRound, applyAction,
  emptyBoard, isLegalCard, legalCardsFor, placeOnBoard, placedCards, penaltyOf,
  publicState, GameError, SUITS, MAX_ROUNDS, STRATEGIC_PASS_LIMIT };
