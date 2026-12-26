// 髒小豬 (Drecksau / Dirty Pig) 線上對戰伺服器 — Node.js, 僅使用內建模組 (http/fs/path/crypto)
// 啟動: node server.js   (PORT 環境變數可指定埠號, 預設 8792)
// HOST 環境變數或 RENDER 環境存在時綁定 0.0.0.0, 否則綁定 127.0.0.1
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 常數 ----------
// 基本版共 66 張: 12 張小豬牌 + 54 張行動牌
const CARD_COUNTS = { mud: 21, farmer: 8, rain: 4, barn: 9, lightning: 4, rod: 4, lock: 4 };
const CARD_NAMES = {
  mud: '泥巴澡', farmer: '農夫洗小豬', rain: '下雨', barn: '豬舍',
  lightning: '打雷', rod: '避雷針', lock: '鎖住豬舍',
};
const DECK_TOTAL = 54;           // 行動牌總數
const PIGS_PER_PLAYER = { 2: 5, 3: 4, 4: 3 };
const HAND_SIZE = 3;
const MAX_PLAYERS = 4;
const MIN_PLAYERS = 2;
const MAX_ROUNDS = 3;
const AI_NAMES = ['AI 泥巴王', 'AI 小豬俠', 'AI 農場妹'];

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function buildDeck() {
  const deck = [];
  for (const [kind, n] of Object.entries(CARD_COUNTS)) for (let i = 0; i < n; i++) deck.push(kind);
  return shuffle(deck);
}
function newPig() { return { dirty: false, barn: false, lock: false, rod: false }; }
function dirtyCount(p) { return p.pigs.filter(pg => pg.dirty).length; }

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
    if (now - room.lastActivity > 2 * 60 * 60 * 1000) { if (room.aiTimer) clearTimeout(room.aiTimer); rooms.delete(code); }
  }
}
function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 80) room.log.splice(0, room.log.length - 80);
}
function newPlayer(name, isAI) {
  return { id: randHex(6), name, token: isAI ? null : randHex(16), isAI: !!isAI,
    score: 0, hand: [], pigs: [], lastSeen: Date.now() };
}
function newRoom(hostName) {
  evictRooms();
  if (rooms.size >= MAX_ROOMS) return null;
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host], phase: 'lobby',
    deck: [], discard: [], currentIdx: 0,
    round: 0, roundWinnerId: null, lastRoundScores: {},
    log: [], aiTimer: null, createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, hostName + ' 建立了房間');
  return { room, player: host };
}
function currentPlayer(room) { return room.players[room.currentIdx]; }

class GameError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- 規則核心 ----------
// 回傳某張牌目前的合法目標清單 [{playerId, pigIndex}]; 下雨是全體效果, 回傳 [{global:true}]
function legalTargets(room, player, kind) {
  const out = [];
  const own = player.pigs.map((pg, i) => ({ pg, i, pid: player.id }));
  const others = [];
  for (const p of room.players) {
    if (p.id === player.id) continue;
    p.pigs.forEach((pg, i) => others.push({ pg, i, pid: p.id }));
  }
  const pick = list => list.forEach(t => out.push({ playerId: t.pid, pigIndex: t.i }));
  switch (kind) {
    case 'mud': pick(own.filter(t => !t.pg.dirty)); break;
    case 'farmer': pick(others.filter(t => t.pg.dirty && !t.pg.lock)); break; // 鎖住的豬舍擋農夫; 只有豬舍擋不住
    case 'rain': out.push({ global: true }); break; // 永遠可出
    case 'barn': pick(own.filter(t => !t.pg.barn)); break;
    case 'lightning': pick(others.filter(t => t.pg.barn && !t.pg.rod)); break;
    case 'rod': pick(own.filter(t => t.pg.barn && !t.pg.rod)); break;
    case 'lock': pick(own.filter(t => t.pg.dirty && t.pg.barn && !t.pg.lock)); break;
    default: break;
  }
  return out;
}
function isPlayable(room, player, kind) { return legalTargets(room, player, kind).length > 0; }
function canRevealRedraw(room, player) {
  return room.phase === 'playing' && player.hand.length === HAND_SIZE &&
    player.hand.every(kind => !isPlayable(room, player, kind));
}

function drawCards(room, player, n) {
  for (let k = 0; k < n; k++) {
    if (room.deck.length === 0) {
      if (room.discard.length === 0) return; // 理論上不會發生 (54 張行動牌)
      room.deck = shuffle(room.discard);
      room.discard = [];
      log(room, '🃏 牌堆抽完了，把棄牌洗回牌堆');
    }
    player.hand.push(room.deck.pop());
  }
}

function startRound(room) {
  const n = room.players.length;
  room.deck = buildDeck();
  room.discard = [];
  room.roundWinnerId = null;
  room.lastRoundScores = {};
  room.players.forEach(p => {
    p.pigs = Array.from({ length: PIGS_PER_PLAYER[n] }, newPig); // 全部乾淨面朝上
    p.hand = [];
    drawCards(room, p, HAND_SIZE);
  });
  room.currentIdx = (room.round - 1) % n; // 起始玩家輪替
  room.phase = 'playing';
  log(room, '🐷 第 ' + room.round + ' 回合開始！每人 ' + PIGS_PER_PLAYER[n] + ' 隻乾淨小豬，由 ' + currentPlayer(room).name + ' 先出牌');
  scheduleAI(room);
}
function startMatch(room) {
  for (const p of room.players) p.score = 0;
  room.round = 1;
  startRound(room);
}
function endRound(room, winner) {
  room.roundWinnerId = winner.id;
  room.lastRoundScores = {};
  for (const p of room.players) {
    const pts = p.id === winner.id ? 5 : dirtyCount(p); // 勝者 +5, 其他人每隻髒小豬 +1
    p.score += pts;
    room.lastRoundScores[p.id] = pts;
  }
  log(room, '🎉 ' + winner.name + ' 的小豬全部變髒了，贏得第 ' + room.round + ' 回合（+5 分）！');
  room.phase = room.round >= MAX_ROUNDS ? 'finished' : 'roundEnd';
  if (room.phase === 'finished') {
    const ranked = [...room.players].sort((a, b) => b.score - a.score);
    log(room, '🏆 比賽結束！冠軍：' + ranked[0].name + '（' + ranked[0].score + ' 分）');
  }
}
function advanceTurn(room) {
  room.currentIdx = (room.currentIdx + 1) % room.players.length;
  scheduleAI(room);
}
function checkTurn(room, player) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
}

// 出一張牌。opts: {mode:'play'|'discard', targetPlayerId, targetPigIndex}
function applyPlay(room, player, cardIndex, opts) {
  checkTurn(room, player);
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= player.hand.length) {
    throw new GameError('手牌編號不正確');
  }
  const mode = (opts && opts.mode) || 'play';
  const kind = player.hand[cardIndex];

  if (mode === 'discard') {
    player.hand.splice(cardIndex, 1);
    room.discard.push(kind);
    log(room, player.name + ' 棄掉一張「' + CARD_NAMES[kind] + '」');
    drawCards(room, player, 1);
    advanceTurn(room);
    return { ok: true };
  }
  if (mode !== 'play') throw new GameError('動作參數不正確');

  // 驗證目標合法性
  const targets = legalTargets(room, player, kind);
  if (targets.length === 0) throw new GameError('這張「' + CARD_NAMES[kind] + '」現在沒有合法目標，不能出');
  let targetPlayer = null, pig = null;
  if (kind !== 'rain') {
    const ok = targets.some(t => t.playerId === opts.targetPlayerId && t.pigIndex === opts.targetPigIndex);
    if (!ok) throw new GameError('目標不合法，請選一隻亮起的小豬');
    targetPlayer = room.players.find(p => p.id === opts.targetPlayerId);
    pig = targetPlayer.pigs[opts.targetPigIndex];
  }

  player.hand.splice(cardIndex, 1);
  const pigNo = opts && Number.isInteger(opts.targetPigIndex) ? opts.targetPigIndex + 1 : 0;
  switch (kind) {
    case 'mud':
      pig.dirty = true;
      room.discard.push(kind);
      log(room, '🟤 ' + player.name + ' 讓自己的第 ' + pigNo + ' 隻小豬洗泥巴澡，變髒了！（' + dirtyCount(player) + '/' + player.pigs.length + '）');
      break;
    case 'farmer':
      pig.dirty = false;
      room.discard.push(kind);
      log(room, '🧑‍🌾 ' + player.name + ' 派農夫把 ' + targetPlayer.name + ' 的第 ' + pigNo + ' 隻小豬洗乾淨了！');
      break;
    case 'rain': {
      room.discard.push(kind);
      const washed = [];
      for (const p of room.players) {
        let c = 0;
        for (const pg of p.pigs) if (pg.dirty && !pg.barn) { pg.dirty = false; c++; }
        if (c) washed.push(p.name + ' ' + c + ' 隻');
      }
      log(room, '🌧️ ' + player.name + ' 打出下雨！沒有豬舍的髒小豬全被沖乾淨' + (washed.length ? '（' + washed.join('、') + '）' : '（沒有小豬受影響）'));
      break;
    }
    case 'barn':
      pig.barn = true; // 豬舍牌留在小豬身上, 不進棄牌堆
      log(room, '🏠 ' + player.name + ' 給自己的第 ' + pigNo + ' 隻小豬蓋了豬舍，不怕下雨了');
      break;
    case 'lightning': {
      const hadLock = pig.lock;
      pig.barn = false; pig.lock = false;
      room.discard.push('barn');
      if (hadLock) room.discard.push('lock');
      room.discard.push(kind);
      log(room, '⚡ ' + player.name + ' 打雷劈壞了 ' + targetPlayer.name + ' 第 ' + pigNo + ' 隻小豬的豬舍' + (hadLock ? '（鎖也一起掉了）' : '') + '！');
      break;
    }
    case 'rod':
      pig.rod = true;
      log(room, '📡 ' + player.name + ' 給自己的第 ' + pigNo + ' 隻小豬的豬舍裝上避雷針，不怕打雷了');
      break;
    case 'lock':
      pig.lock = true;
      log(room, '🔒 ' + player.name + ' 鎖住了自己的第 ' + pigNo + ' 隻髒小豬的豬舍，農夫洗不到了' +
        (pig.rod ? '——豬舍＋鎖＋避雷針，幸運小豬誕生！🍀' : ''));
      break;
  }

  // 勝負判定: 自己全部小豬變髒立即獲勝 (只有泥巴澡能造成)
  if (player.pigs.every(pg => pg.dirty)) { endRound(room, player); return { ok: true, roundWon: true }; }
  drawCards(room, player, 1);
  advanceTurn(room);
  return { ok: true };
}

// 三張手牌都不能出時: 亮牌、全棄、抽三張新的, 結束回合
function applyRedraw(room, player) {
  checkTurn(room, player);
  if (!canRevealRedraw(room, player)) {
    throw new GameError('只有三張手牌都不能出時，才能亮牌換牌');
  }
  log(room, '🙌 ' + player.name + ' 亮出手牌（' + player.hand.map(k => CARD_NAMES[k]).join('、') + '），三張都不能出，全部棄掉重抽三張');
  room.discard.push(...player.hand);
  player.hand = [];
  drawCards(room, player, HAND_SIZE);
  advanceTurn(room);
  return { ok: true };
}

// 行動牌守恆檢查用: 牌堆+手牌+棄牌+附著在小豬身上的豬舍/鎖/避雷針
function countActionCards(room) {
  let n = room.deck.length + room.discard.length;
  for (const p of room.players) {
    n += p.hand.length;
    for (const pg of p.pigs) n += (pg.barn ? 1 : 0) + (pg.lock ? 1 : 0) + (pg.rod ? 1 : 0);
  }
  return n;
}

// ---------- AI ----------
function aiChoose(room, ai) {
  // 三張都不能出 -> 亮牌換牌
  if (canRevealRedraw(room, ai)) return { redraw: true };
  const myDirty = dirtyCount(ai);
  const cleanLeft = ai.pigs.length - myDirty;
  const leader = room.players.filter(p => p.id !== ai.id)
    .sort((a, b) => dirtyCount(b) - dirtyCount(a))[0];
  const leaderDirty = leader ? dirtyCount(leader) : 0;
  const leaderThreat = leader && (leader.pigs.length - leaderDirty) <= 1; // 領先者只差一隻

  let best = null; // {value, cardIndex, opts}
  const consider = (value, cardIndex, opts) => {
    if (!best || value > best.value) best = { value, cardIndex, opts };
  };
  ai.hand.forEach((kind, cardIndex) => {
    const targets = legalTargets(room, ai, kind);
    if (!targets.length) return;
    for (const t of targets) {
      const opts = { mode: 'play', targetPlayerId: t.playerId, targetPigIndex: t.pigIndex };
      const tp = t.playerId ? room.players.find(p => p.id === t.playerId) : null;
      const pig = tp ? tp.pigs[t.pigIndex] : null;
      let v = 0;
      switch (kind) {
        case 'mud':
          v = cleanLeft === 1 ? 1000 : 55 + myDirty * 4 + (pig.barn ? 6 : 0);
          break;
        case 'barn':
          v = pig.dirty ? 48 : 16;
          break;
        case 'lock':
          v = 52 + (pig.rod ? 8 : 0);
          break;
        case 'rod':
          v = pig.dirty ? (pig.lock ? 50 : 34) : 14;
          break;
        case 'farmer': {
          const td = dirtyCount(tp);
          v = 12 + td * 13 + ((tp.pigs.length - td) <= 1 ? 70 : 0);
          break;
        }
        case 'lightning': {
          const td = dirtyCount(tp);
          v = 10 + td * 6 + (pig.dirty ? 12 : 0) + (pig.lock ? 22 : 0) + (leaderThreat && tp.id === leader.id ? 30 : 0);
          break;
        }
        case 'rain': {
          let hurtOthers = 0, hurtSelf = 0;
          for (const p of room.players) {
            const c = p.pigs.filter(pg => pg.dirty && !pg.barn).length;
            if (p.id === ai.id) hurtSelf = c; else hurtOthers += c;
          }
          // 只在傷對手比傷自己多時才下雨; 領先者快贏時加權
          v = (hurtOthers - hurtSelf) * 20 + (leaderThreat && leader.pigs.some(pg => pg.dirty && !pg.barn) ? 45 : 0);
          if (hurtOthers <= hurtSelf && !leaderThreat) v = -50;
          break;
        }
      }
      consider(v, cardIndex, opts);
    }
  });

  // 最好的出牌價值太低 (例如下雨只會傷自己) -> 棄掉最沒用的牌
  if (!best || best.value < 12) {
    const keepValue = { mud: 60, barn: 40, lock: 34, rod: 28, farmer: 22, lightning: 16, rain: 8 };
    let di = 0, dv = Infinity;
    ai.hand.forEach((kind, i) => {
      let kv = keepValue[kind];
      if (!isPlayable(room, ai, kind)) kv -= 18; // 現在不能出的牌優先棄
      if (kind === 'rain') {
        const hurtSelf = ai.pigs.filter(pg => pg.dirty && !pg.barn).length;
        if (hurtSelf > 0) kv -= hurtSelf * 8;
      }
      if (kv < dv) { dv = kv; di = i; }
    });
    return { cardIndex: di, opts: { mode: 'discard' } };
  }
  return best;
}
function aiMove(room) {
  const ai = currentPlayer(room);
  if (!ai || !ai.isAI || room.phase !== 'playing') return;
  try {
    const move = aiChoose(room, ai);
    if (move.redraw) applyRedraw(room, ai);
    else applyPlay(room, ai, move.cardIndex, move.opts);
  } catch (e) {
    console.error('AI 出牌失敗, 改為棄牌:', e.message);
    try { applyPlay(room, ai, 0, { mode: 'discard' }); }
    catch (e2) { console.error('AI 棄牌也失敗:', e2.message); }
  }
}
function scheduleAI(room) {
  if (room.phase !== 'playing') return;
  const cur = currentPlayer(room);
  if (!cur || !cur.isAI || room.aiTimer) return;
  const delay = Number(process.env.AI_DELAY_MS) >= 0 && process.env.AI_DELAY_MS !== undefined
    ? Number(process.env.AI_DELAY_MS) : 900;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiMove(room); } catch (e) { console.error('AI move error:', e); }
  }, delay);
}

// ---------- 狀態序列化 (個人化: 手牌僅本人可見) ----------
function publicState(room, you) {
  const now = Date.now();
  const state = {
    roomCode: room.code,
    phase: room.phase,
    hostId: room.hostId,
    round: room.round,
    maxRounds: MAX_ROUNDS,
    roundWinnerId: room.roundWinnerId,
    lastRoundScores: room.lastRoundScores,
    players: room.players.map(p => ({
      id: p.id, name: p.name, score: p.score, isAI: p.isAI,
      isHost: p.id === room.hostId, online: p.isAI || (now - p.lastSeen < 10000),
      handCount: p.hand.length,
      pigs: p.pigs.map(pg => ({ dirty: pg.dirty, barn: pg.barn, lock: pg.lock, rod: pg.rod })),
      dirtyCount: dirtyCount(p),
    })),
    deckCount: room.deck.length,
    discardCount: room.discard.length,
    deckTotal: DECK_TOTAL,
    currentPlayerId: room.phase === 'playing' ? currentPlayer(room).id : null,
    log: room.log.slice(-40),
    you: null,
  };
  if (you) {
    const isCurrent = room.phase === 'playing' && currentPlayer(room).id === you.id;
    state.you = {
      playerId: you.id, isHost: you.id === room.hostId, isCurrent,
      hand: you.hand.slice(),
      legalTargets: isCurrent ? you.hand.map(kind => legalTargets(room, you, kind)) : you.hand.map(() => []),
      canRevealRedraw: isCurrent && canRevealRedraw(room, you),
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

      const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|start|play|redraw|next-round|rematch|state)$/);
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
          if (room.players.length >= MAX_PLAYERS) return sendJson(res, 400, { error: '房間已滿（最多 4 人）' });
          const p = newPlayer(cleanNickname(body.nickname), false);
          room.players.push(p);
          log(room, p.name + ' 加入了房間');
          return sendJson(res, 200, { playerId: p.id, token: p.token });
        }
        const player = authPlayer(room, body.token || '');
        if (action === 'ai') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
          if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
          if (room.players.length >= MAX_PLAYERS) throw new GameError('房間已滿（最多 4 人）');
          const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 小豬', true);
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
          const result = applyPlay(room, player, body.cardIndex, {
            mode: body.mode, targetPlayerId: body.targetPlayerId, targetPigIndex: body.targetPigIndex,
          });
          return sendJson(res, 200, { ok: true, roundWon: !!result.roundWon });
        }
        if (action === 'redraw') {
          applyRedraw(room, player);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'next-round') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以開始下一回合', 403);
          if (room.phase !== 'roundEnd') throw new GameError('目前不在回合結束階段');
          room.round++;
          startRound(room);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'rematch') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以重開比賽', 403);
          if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
          room.phase = 'lobby';
          room.deck = []; room.discard = []; room.round = 0;
          room.roundWinnerId = null; room.lastRoundScores = {};
          for (const p of room.players) { p.score = 0; p.hand = []; p.pigs = []; }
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
const PORT = Number(process.env.PORT) || 8792;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('髒小豬線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}
module.exports = { server, createHandler, rooms, newRoom, newPlayer, startMatch, startRound,
  applyPlay, applyRedraw, buildDeck, legalTargets, isPlayable, canRevealRedraw,
  countActionCards, publicState, aiChoose, GameError,
  CARD_COUNTS, CARD_NAMES, DECK_TOTAL, PIGS_PER_PLAYER, HAND_SIZE, MAX_ROUNDS };
