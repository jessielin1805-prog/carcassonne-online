'use strict';
/* 九九 (Ninety-Nine) 線上多人撲克遊戲 — Node.js, zero dependencies.
   Module contract: exports { createHandler }; handler serves GET / -> client.html
   and /api/... routes (url pre-stripped of mount prefix). Direct run: PORT 8805. */
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CLIENT_HTML = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
const MAX_BODY = 16 * 1024;
const ROOM_IDLE_MS = 2 * 60 * 60 * 1000;
const RATE_LIMIT = 2400; // per IP per minute (polling friendly)

const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const FACE_ADD = { '2': 2, '3': 3, '6': 6, '7': 7, '8': 8, '9': 9 };
const EFFECT_LABEL = {
  A: '+1 或 +11', '2': '+2', '3': '+3', '4': '迴轉', '5': '指定', '6': '+6',
  '7': '+7', '8': '+8', '9': '+9', '10': '+10 或 -10', J: '跳過',
  Q: '+20 或 -20', K: '變 99', JOKER: '歸零'
};

class GameError extends Error {
  constructor(message, status) { super(message); this.status = status || 400; }
}

function buildDeck() {
  const deck = [];
  let id = 0;
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ id: id++, rank, suit });
  deck.push({ id: id++, rank: 'JOKER', suit: null });
  deck.push({ id: id++, rank: 'JOKER', suit: null });
  return deck; // 54 cards
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function cardName(card) {
  if (card.rank === 'JOKER') return '鬼牌';
  const s = { S: '♠', H: '♥', D: '♦', C: '♣' }[card.suit];
  return s + card.rank;
}

/* Legal options for a card at a given total.
   Returns array of { choice, label, resultTotal } ; empty = not playable.
   choice: delta for A/10/Q, null otherwise. For '5', targets handled separately. */
function legalOptions(card, total) {
  const opts = [];
  const r = card.rank;
  if (r === 'A') {
    if (total + 1 <= 99) opts.push({ choice: 1, label: '+1', resultTotal: total + 1 });
    if (total + 11 <= 99) opts.push({ choice: 11, label: '+11', resultTotal: total + 11 });
  } else if (FACE_ADD[r] !== undefined) {
    const v = FACE_ADD[r];
    if (total + v <= 99) opts.push({ choice: null, label: '+' + v, resultTotal: total + v });
  } else if (r === '4') {
    opts.push({ choice: null, label: '迴轉方向', resultTotal: total });
  } else if (r === '5') {
    opts.push({ choice: null, label: '指定下一位', resultTotal: total });
  } else if (r === '10') {
    if (total + 10 <= 99) opts.push({ choice: 10, label: '+10', resultTotal: total + 10 });
    opts.push({ choice: -10, label: '-10', resultTotal: Math.max(0, total - 10) });
  } else if (r === 'J') {
    opts.push({ choice: null, label: '跳過下一位', resultTotal: total });
  } else if (r === 'Q') {
    if (total + 20 <= 99) opts.push({ choice: 20, label: '+20', resultTotal: total + 20 });
    opts.push({ choice: -20, label: '-20', resultTotal: Math.max(0, total - 20) });
  } else if (r === 'K') {
    opts.push({ choice: null, label: '總數變 99', resultTotal: 99 });
  } else if (r === 'JOKER') {
    opts.push({ choice: null, label: '總數歸零', resultTotal: 0 });
  }
  return opts;
}
function hasAnyLegal(hand, total) {
  return hand.some(c => legalOptions(c, total).length > 0);
}

/* ---------------- rooms ---------------- */
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newRoomCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function cleanName(name) {
  const n = String(name || '').trim().slice(0, 12);
  return n || '玩家';
}
function makePlayer(name, isAI) {
  return {
    id: crypto.randomUUID(), name: cleanName(name), isAI: !!isAI,
    token: crypto.randomUUID(), hand: [], lives: 3, alive: true, lastSeen: Date.now()
  };
}
function log(room, text) {
  room.log.push(text);
  if (room.log.length > 30) room.log.splice(0, room.log.length - 30);
}
function alivePlayers(room) { return room.players.filter(p => p.alive); }
function currentPlayer(room) { return room.players[room.currentIdx]; }

function drawCards(room, player, count) {
  for (let i = 0; i < count; i++) {
    if (room.deck.length === 0) {
      if (room.discard.length === 0) return;
      room.deck = shuffle(room.discard);
      room.discard = [];
      log(room, '牌堆抽完了，棄牌洗回牌堆（總數不變）');
    }
    player.hand.push(room.deck.pop());
  }
}

function startMatch(room) {
  room.deck = shuffle(buildDeck());
  room.discard = [];
  room.total = 0;
  room.direction = 1;
  room.phase = 'playing';
  room.winner = null;
  room.lastPlay = null;
  room.turnCount = 0;
  for (const p of room.players) { p.hand = []; p.lives = 3; p.alive = true; }
  for (const p of room.players) drawCards(room, p, 5);
  room.currentIdx = Math.floor(Math.random() * room.players.length);
  log(room, '遊戲開始！每人 5 張牌、3 枚籌碼，總數從 0 開始，由 ' + currentPlayer(room).name + ' 先出');
  beginTurn(room);
}

function beginTurn(room) {
  if (room.phase !== 'playing') return;
  const p = currentPlayer(room);
  room.mustLoseLife = !hasAnyLegal(p.hand, room.total);
  if (room.mustLoseLife) {
    log(room, p.name + ' 沒有任何牌能出（總數 ' + room.total + '），要損失 1 枚籌碼！');
  }
  scheduleAI(room);
}

function advance(room, steps) {
  const n = room.players.length;
  let idx = room.currentIdx;
  let moved = 0;
  while (moved < steps) {
    idx = ((idx + room.direction) % n + n) % n;
    if (room.players[idx].alive) moved++;
  }
  room.currentIdx = idx;
}

function checkWinner(room) {
  const alive = alivePlayers(room);
  if (alive.length === 1) {
    room.phase = 'finished';
    room.winner = { id: alive[0].id, name: alive[0].name };
    room.mustLoseLife = false;
    log(room, '🏆 ' + alive[0].name + ' 是最後留有籌碼的人，贏得整場比賽！');
    return true;
  }
  return false;
}

function applyPlay(room, player, cardIndex, choice, targetId) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (room.mustLoseLife) throw new GameError('你沒有能出的牌，請先確認損失籌碼');
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= player.hand.length) {
    throw new GameError('牌的編號不正確');
  }
  const card = player.hand[cardIndex];
  const options = legalOptions(card, room.total);
  if (options.length === 0) {
    throw new GameError('這張牌會讓總數超過 99，不能出');
  }
  let opt;
  if (choice === undefined || choice === null) {
    if (options.length > 1) throw new GameError('這張牌需要選擇效果（' + options.map(o => o.label).join(' / ') + '）');
    opt = options[0];
  } else {
    opt = options.find(o => o.choice === choice);
    if (!opt) throw new GameError('這個選擇不合法（會超過 99 或效果不存在）');
  }
  let target = null;
  if (card.rank === '5') {
    target = room.players.find(p => p.id === targetId);
    if (!target || !target.alive || target.id === player.id) {
      throw new GameError('請指定一位其他存活的玩家');
    }
  }

  // remove card, apply effect
  player.hand.splice(cardIndex, 1);
  room.discard.push(card);
  const before = room.total;
  room.total = opt.resultTotal;
  let effectText;
  switch (card.rank) {
    case '4':
      room.direction = -room.direction;
      effectText = '方向迴轉！現在' + (room.direction === 1 ? '順時針' : '逆時針');
      break;
    case '5': effectText = '指定 ' + target.name + ' 接著出牌'; break;
    case 'J': effectText = '跳過下一位玩家'; break;
    case 'K': effectText = '總數直接變成 99！'; break;
    case 'JOKER': effectText = '總數歸零！'; break;
    default: effectText = '總數 ' + before + ' → ' + room.total;
  }
  room.lastPlay = {
    playerId: player.id, playerName: player.name,
    card: { rank: card.rank, suit: card.suit }, effectText, total: room.total
  };
  log(room, player.name + ' 打出 ' + cardName(card) + '（' + EFFECT_LABEL[card.rank] + '），' + effectText);
  room.turnCount++;

  // draw back to 5
  drawCards(room, player, 5 - player.hand.length);

  // advance turn
  if (card.rank === '5') {
    room.currentIdx = room.players.indexOf(target);
  } else if (card.rank === 'J') {
    advance(room, alivePlayers(room).length > 2 ? 2 : 1);
    if (alivePlayers(room).length === 2) {
      // with 2 players skip = play again
      room.currentIdx = room.players.indexOf(player);
      log(room, '只剩兩人，跳過等於 ' + player.name + ' 再出一張');
    }
  } else {
    advance(room, 1);
  }
  beginTurn(room);
}

function applyLoseLife(room, player) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (!room.mustLoseLife) throw new GameError('你還有能出的牌，不用損失籌碼');
  if (hasAnyLegal(player.hand, room.total)) throw new GameError('你還有能出的牌，不用損失籌碼');
  player.lives -= 1;
  room.mustLoseLife = false;
  log(room, '💥 ' + player.name + ' 爆了！損失 1 枚籌碼（剩 ' + Math.max(0, player.lives) + ' 枚），總數歸零重新開始');
  room.total = 0;
  room.direction = 1;
  room.lastPlay = null;
  if (player.lives <= 0) {
    player.alive = false;
    room.discard.push(...player.hand);
    player.hand = [];
    log(room, player.name + ' 籌碼用完了，出局！');
    if (checkWinner(room)) return;
    advance(room, 1); // next alive player starts new round
  }
  // otherwise the same player starts the new round (hand kept)
  log(room, '新的一輪由 ' + currentPlayer(room).name + ' 開始，總數 0');
  beginTurn(room);
}

/* ---------------- AI ---------------- */
function aiChoosePlay(room, player) {
  let best = null;
  player.hand.forEach((card, cardIndex) => {
    for (const opt of legalOptions(card, room.total)) {
      const t = opt.resultTotal;
      let score = t + Math.random() * 3;
      if (t === 99) score += 25;                       // maximum pressure
      if (card.rank === 'K' && room.total < 70) score = 30 + Math.random() * 3; // don't waste K early
      if (card.rank === 'JOKER') score = room.total > 90 ? 60 : -40;            // save joker for emergencies
      if (card.rank === '4' || card.rank === 'J') score = room.total + 6 + Math.random() * 3;
      if (card.rank === '5') score = room.total + 7 + Math.random() * 3;
      if ((card.rank === 'Q' || card.rank === '10') && opt.choice < 0) score -= 15; // defensive, last resort
      if (card.rank === 'A' && opt.choice === 1) score -= 4; // prefer +11 pressure, keep flexibility
      let targetId = null;
      if (card.rank === '5') {
        const others = alivePlayers(room).filter(p => p.id !== player.id);
        others.sort((a, b) => (a.lives - b.lives) || (a.hand.length - b.hand.length));
        targetId = others[0].id;
      }
      if (!best || score > best.score) best = { score, cardIndex, choice: opt.choice, targetId };
    }
  });
  return best;
}

function scheduleAI(room) {
  if (room.phase !== 'playing' || room.aiTimer) return;
  const p = currentPlayer(room);
  if (!p.isAI) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    if (room.phase !== 'playing') return;
    const cur = currentPlayer(room);
    if (!cur.isAI) return;
    try {
      if (room.mustLoseLife) applyLoseLife(room, cur);
      else {
        const move = aiChoosePlay(room, cur);
        if (move) applyPlay(room, cur, move.cardIndex, move.choice, move.targetId);
      }
    } catch (e) { /* AI should always be legal; ignore */ }
  }, parseInt(process.env.POKER99_AI_DELAY_MS || '0', 10) || (900 + Math.random() * 700));
  if (room.aiTimer.unref) room.aiTimer.unref();
}

/* ---------------- state ---------------- */
function publicState(room, me) {
  const cur = room.phase === 'lobby' ? null : currentPlayer(room);
  return {
    roomCode: room.code,
    phase: room.phase,
    hostId: room.hostId,
    total: room.total,
    direction: room.direction,
    deckCount: room.deck ? room.deck.length : 0,
    currentPlayerId: cur ? cur.id : null,
    mustLoseLife: !!room.mustLoseLife,
    lastPlay: room.lastPlay,
    winner: room.winner,
    log: room.log.slice(-20),
    players: room.players.map(p => ({
      id: p.id, name: p.name, isAI: p.isAI, lives: Math.max(0, p.lives),
      alive: p.alive, handCount: p.hand.length,
      isCurrent: cur ? cur.id === p.id : false
    })),
    you: me ? {
      id: me.id, name: me.name, lives: Math.max(0, me.lives), alive: me.alive,
      isHost: room.hostId === me.id,
      isTurn: cur ? cur.id === me.id : false,
      hand: me.hand.map((card, i) => ({
        index: i, rank: card.rank, suit: card.suit,
        effect: EFFECT_LABEL[card.rank],
        options: room.phase === 'playing' ? legalOptions(card, room.total) : []
      }))
    } : null
  };
}

/* ---------------- HTTP ---------------- */
const rateMap = new Map();
function rateLimited(ip) {
  const now = Date.now();
  let rec = rateMap.get(ip);
  if (!rec || now - rec.start > 60000) { rec = { start: now, count: 0 }; rateMap.set(ip, rec); }
  rec.count++;
  return rec.count > RATE_LIMIT;
}
function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new GameError('資料太大', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new GameError('JSON 格式錯誤')); }
    });
    req.on('error', reject);
  });
}
function getRoom(code) {
  const room = rooms.get(code);
  if (!room) throw new GameError('找不到這個房間代碼', 404);
  room.lastActive = Date.now();
  return room;
}
function authPlayer(room, token) {
  const p = room.players.find(pl => pl.token === token);
  if (!p) throw new GameError('身分驗證失敗，請重新加入房間', 403);
  p.lastSeen = Date.now();
  return p;
}
function requireHost(room, player) {
  if (room.hostId !== player.id) throw new GameError('只有房主可以這樣做', 403);
}

const AI_NAMES = ['AI 阿九', 'AI 小十', 'AI 牌神', 'AI 籌碼王'];

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const ip = clientIp(req) || 'unknown';
  if (rateLimited(ip)) return sendJSON(res, 429, { error: '請求太頻繁，請稍等一下' });

  if (req.method === 'GET' && pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(CLIENT_HTML);
  }

  try {
    const parts = pathname.split('/').filter(Boolean); // ['api','rooms',...]
    if (parts[0] !== 'api' || parts[1] !== 'rooms') throw new GameError('找不到路徑', 404);

    if (req.method === 'POST' && parts.length === 2) {
      const body = await readBody(req);
      const code = newRoomCode();
      const host = makePlayer(body.nickname, false);
      const room = {
        code, hostId: host.id, players: [host], phase: 'lobby',
        deck: [], discard: [], total: 0, direction: 1, currentIdx: 0,
        mustLoseLife: false, lastPlay: null, winner: null, log: [],
        turnCount: 0, aiTimer: null, lastActive: Date.now()
      };
      rooms.set(code, room);
      log(room, host.name + ' 建立了房間');
      return sendJSON(res, 200, { roomCode: code, playerId: host.id, token: host.token });
    }

    const code = (parts[2] || '').toUpperCase();
    const action = parts[3];
    const room = getRoom(code);

    if (req.method === 'GET' && action === 'state') {
      const token = url.searchParams.get('token');
      const me = token ? room.players.find(p => p.token === token) : null;
      if (me) me.lastSeen = Date.now();
      return sendJSON(res, 200, publicState(room, me));
    }
    if (req.method !== 'POST') throw new GameError('找不到路徑', 404);
    const body = await readBody(req);

    if (action === 'join') {
      // 暱稱回收: 同名真人玩家離線逾 30 秒時, 用原暱稱重新加入即可回到座位
      const reclaimName = cleanName(body.nickname);
      const reclaim = room.players.find(p => !p.isAI && p.name === reclaimName && (!p.lastSeen || Date.now() - p.lastSeen > 30000));
      if (reclaim) {
        reclaim.lastSeen = Date.now();
        log(room, reclaim.name + ' 重新連線回到座位');
        return sendJSON(res, 200, { roomCode: code, playerId: reclaim.id, token: reclaim.token, rejoined: true });
      }
      if (room.phase !== 'lobby') throw new GameError('遊戲已經開始，無法加入');
      if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
      const p = makePlayer(body.nickname, false);
      room.players.push(p);
      log(room, p.name + ' 加入了房間');
      return sendJSON(res, 200, { roomCode: code, playerId: p.id, token: p.token });
    }

    const me = authPlayer(room, body.token);

    if (action === 'ai') {
      requireHost(room, me);
      if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加 AI');
      if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
      const used = room.players.filter(p => p.isAI).length;
      const ai = makePlayer(AI_NAMES[used % AI_NAMES.length], true);
      room.players.push(ai);
      log(room, ai.name + ' 加入了房間');
      return sendJSON(res, 200, publicState(room, me));
    }
    if (action === 'start') {
      requireHost(room, me);
      if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
      if (room.players.length < 2) throw new GameError('至少需要 2 位玩家（可以加 AI 補位）');
      startMatch(room);
      return sendJSON(res, 200, publicState(room, me));
    }
    if (action === 'rematch') {
      requireHost(room, me);
      if (room.phase !== 'finished') throw new GameError('比賽還沒結束');
      log(room, me.name + ' 開了新的一場比賽');
      startMatch(room);
      return sendJSON(res, 200, publicState(room, me));
    }
    if (action === 'action') {
      if (body.type === 'play') {
        applyPlay(room, me, body.cardIndex, body.choice, body.targetId);
      } else if (body.type === 'loseLife') {
        applyLoseLife(room, me);
      } else {
        throw new GameError('不明的動作');
      }
      return sendJSON(res, 200, publicState(room, me));
    }
    throw new GameError('找不到路徑', 404);
  } catch (e) {
    if (e instanceof GameError) return sendJSON(res, e.status, { error: e.message });
    console.error(e);
    return sendJSON(res, 500, { error: '伺服器錯誤' });
  }
}

function createHandler() {
  return (req, res) => { handle(req, res); };
}

// idle room eviction
const evictTimer = setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActive > ROOM_IDLE_MS) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);
if (evictTimer.unref) evictTimer.unref();

if (require.main === module) {
  const port = parseInt(process.env.PORT || '8805', 10);
  const host = (process.env.HOST || process.env.RENDER) ? '0.0.0.0' : '127.0.0.1';
  http.createServer(createHandler()).listen(port, host, () => {
    console.log('九九 Ninety-Nine server listening on http://' + host + ':' + port);
  });
}

module.exports = {
  createHandler, buildDeck, legalOptions, hasAnyLegal, EFFECT_LABEL,
  _internals: { rooms, applyPlay, applyLoseLife, startMatch, makePlayer, aiChoosePlay }
};
