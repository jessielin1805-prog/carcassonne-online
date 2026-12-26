'use strict';
/* 大老二 Big Two — zero-dependency Node server.
   Module contract: exports createHandler() -> async (req,res) handler.
   Handler expects req.url already stripped of any mount prefix:
     GET / or /index.html -> client.html
     API under /api/... relative to mount point. */
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CLIENT_HTML = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
const AI_DELAY = () => {
  const v = parseInt(process.env.AI_DELAY_MS || '750', 10);
  return Number.isFinite(v) && v >= 0 ? v : 750;
};

/* ---------------- cards & combos ----------------
   rank: 3..10, 11=J, 12=Q, 13=K, 14=A, 15=2   (2 highest)
   suit: 0=♣ 1=♦ 2=♥ 3=♠                        (♠ highest) */
const SUITS = ['♣', '♦', '♥', '♠'];
const RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2' };
const rankLabel = r => RANK_LABEL[r] || String(r);
function makeCard(rank, suit) { return { id: (rank - 3) * 4 + suit, rank, suit }; }
function cardFromId(id) { return { id, rank: Math.floor(id / 4) + 3, suit: id % 4 }; }
const cardName = c => SUITS[c.suit] + rankLabel(c.rank);
const is3D = c => c.rank === 3 && c.suit === 1;

/* Straight sequences in ascending strength (Taiwan common order):
   34567 < 45678 < ... < 10JQKA < JQKA2 < A2345 < 23456 */
const STRAIGHTS = [
  { ranks: [3, 4, 5, 6, 7], top: 7 },
  { ranks: [4, 5, 6, 7, 8], top: 8 },
  { ranks: [5, 6, 7, 8, 9], top: 9 },
  { ranks: [6, 7, 8, 9, 10], top: 10 },
  { ranks: [7, 8, 9, 10, 11], top: 11 },
  { ranks: [8, 9, 10, 11, 12], top: 12 },
  { ranks: [9, 10, 11, 12, 13], top: 13 },
  { ranks: [10, 11, 12, 13, 14], top: 14 },
  { ranks: [11, 12, 13, 14, 15], top: 15 },
  { ranks: [3, 4, 5, 14, 15], top: 15 },   // A2345
  { ranks: [3, 4, 5, 6, 15], top: 15 },    // 23456 (highest)
];
const TYPE_NAME = {
  single: '單張', pair: '對子', triple: '三條', straight: '順子',
  flush: '同花', fullhouse: '葫蘆', four: '鐵支', straightflush: '同花順',
};
const TYPE_RANK5 = { straight: 1, flush: 2, fullhouse: 3, four: 4, straightflush: 5 };

function cmpArr(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}

/* detectCombo(cards) -> combo object or null.
   combo: {type, name, count, typeRank (5-card only, else 0), strength:[..]} */
function detectCombo(cards) {
  if (!Array.isArray(cards) || ![1, 2, 3, 5].includes(cards.length)) return null;
  const cs = [...cards].sort((a, b) => a.rank - b.rank || a.suit - b.suit);
  const ranks = cs.map(c => c.rank);
  const maxSuit = Math.max(...cs.map(c => c.suit));
  if (cs.length === 1)
    return { type: 'single', name: TYPE_NAME.single, count: 1, typeRank: 0, strength: [cs[0].rank, cs[0].suit] };
  if (cs.length === 2) {
    if (ranks[0] !== ranks[1]) return null;
    return { type: 'pair', name: TYPE_NAME.pair, count: 2, typeRank: 0, strength: [ranks[0], maxSuit] };
  }
  if (cs.length === 3) {
    if (!(ranks[0] === ranks[1] && ranks[1] === ranks[2])) return null;
    return { type: 'triple', name: TYPE_NAME.triple, count: 3, typeRank: 0, strength: [ranks[0], maxSuit] };
  }
  // 5 cards
  const flush = cs.every(c => c.suit === cs[0].suit);
  const rankSet = [...new Set(ranks)].sort((a, b) => a - b).join(',');
  const sIdx = STRAIGHTS.findIndex(s => [...s.ranks].sort((a, b) => a - b).join(',') === rankSet);
  const counts = {};
  ranks.forEach(r => counts[r] = (counts[r] || 0) + 1);
  const groups = Object.entries(counts).map(([r, n]) => ({ rank: +r, n })).sort((a, b) => b.n - a.n || b.rank - a.rank);
  if (sIdx >= 0 && flush) {
    const topCard = cs.find(c => c.rank === STRAIGHTS[sIdx].top);
    return { type: 'straightflush', name: TYPE_NAME.straightflush, count: 5, typeRank: 5, strength: [sIdx, topCard.suit] };
  }
  if (groups[0].n === 4)
    return { type: 'four', name: TYPE_NAME.four, count: 5, typeRank: 4, strength: [groups[0].rank] };
  if (groups[0].n === 3 && groups[1] && groups[1].n === 2)
    return { type: 'fullhouse', name: TYPE_NAME.fullhouse, count: 5, typeRank: 3, strength: [groups[0].rank] };
  if (flush) {
    const desc = [...ranks].sort((a, b) => b - a);
    return { type: 'flush', name: TYPE_NAME.flush, count: 5, typeRank: 2, strength: [...desc, cs[0].suit] };
  }
  if (sIdx >= 0) {
    const topCard = cs.find(c => c.rank === STRAIGHTS[sIdx].top);
    return { type: 'straight', name: TYPE_NAME.straight, count: 5, typeRank: 1, strength: [sIdx, topCard.suit] };
  }
  return null;
}

/* Does combo a beat combo b (b = table combo)? Same count required;
   5-card hands compare by type ranking first. */
function beats(a, b) {
  if (!a || !b || a.count !== b.count) return false;
  if (a.count === 5 && a.typeRank !== b.typeRank) return a.typeRank > b.typeRank;
  return cmpArr(a.strength, b.strength) > 0;
}

/* Generate a useful (not exhaustive) set of legal candidate plays from a hand.
   Each candidate: {cards:[card..], combo}. Filtered by table combo / 3♦ rule. */
function generateCandidates(hand, tableCombo, mustInclude3D) {
  const byRank = {}, bySuit = {};
  for (const c of hand) {
    (byRank[c.rank] = byRank[c.rank] || []).push(c);
    (bySuit[c.suit] = bySuit[c.suit] || []).push(c);
  }
  for (const k in byRank) byRank[k].sort((a, b) => a.suit - b.suit);
  for (const k in bySuit) bySuit[k].sort((a, b) => a.rank - b.rank);
  const out = [];
  const add = cards => {
    if (!cards || cards.length === 0) return;
    if (mustInclude3D && !cards.some(is3D)) return;
    const combo = detectCombo(cards);
    if (!combo) return;
    if (tableCombo && !beats(combo, tableCombo)) return;
    out.push({ cards: [...cards], combo });
  };
  // singles / pairs / triples (lowest suits; also highest-suit single for endgame)
  for (const c of hand) add([c]);
  for (const r in byRank) {
    const g = byRank[r];
    if (g.length >= 2) { add(g.slice(0, 2)); add(g.slice(-2)); }
    if (g.length >= 3) add(g.slice(0, 3));
    if (g.length === 4) { // four + lowest other card
      const others = hand.filter(c => c.rank !== +r).sort((a, b) => a.rank - b.rank || a.suit - b.suit);
      if (others.length) add([...g, others[0]]);
    }
  }
  // straights (lowest suit per rank, and highest suit per rank)
  for (const s of STRAIGHTS) {
    if (s.ranks.every(r => byRank[r])) {
      add(s.ranks.map(r => byRank[r][0]));
      add(s.ranks.map(r => byRank[r][byRank[r].length - 1]));
    }
  }
  // flushes (lowest five of a suit; also a version containing 3♦ when required)
  for (const su in bySuit) {
    const g = bySuit[su];
    if (g.length >= 5) {
      add(g.slice(0, 5));
      if (mustInclude3D && g.some(is3D)) {
        const rest = g.filter(c => !is3D(c)).slice(0, 4);
        add([g.find(is3D), ...rest]);
      }
    }
  }
  // full houses (each triple rank + lowest pair rank)
  const tripleRanks = Object.keys(byRank).filter(r => byRank[r].length >= 3).map(Number);
  const pairRanks = Object.keys(byRank).filter(r => byRank[r].length >= 2).map(Number).sort((a, b) => a - b);
  for (const tr of tripleRanks) {
    const pr = pairRanks.find(r => r !== tr);
    if (pr !== undefined) add([...byRank[tr].slice(0, 3), ...byRank[pr].slice(0, 2)]);
    if (mustInclude3D && tr === 3) {
      const pr2 = pairRanks.find(r => r !== tr);
      if (pr2 !== undefined) add([byRank[3].find(is3D), ...byRank[3].filter(c => !is3D(c)).slice(0, 2), ...byRank[pr2].slice(0, 2)]);
    }
  }
  // dedupe by card id set
  const seen = new Set(), uniq = [];
  for (const c of out) {
    const key = c.cards.map(x => x.id).sort((a, b) => a - b).join(',');
    if (!seen.has(key)) { seen.add(key); uniq.push(c); }
  }
  return uniq;
}

/* ---------------- rooms ---------------- */
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  let code;
  do { code = Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
const AI_NAMES = ['AI 阿強', 'AI 小美', 'AI 老王', 'AI 牌神', 'AI 阿花'];
let aiNameIdx = 0;

function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 30) room.log = room.log.slice(-30);
  room.version++;
  room.updatedAt = Date.now();
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function sortHand(hand) { hand.sort((a, b) => a.rank - b.rank || a.suit - b.suit); }

function dealRound(room) {
  const deck = [];
  for (let r = 3; r <= 15; r++) for (let s = 0; s < 4; s++) deck.push(makeCard(r, s));
  shuffle(deck);
  room.players.forEach((p, i) => {
    p.hand = deck.slice(i * 13, i * 13 + 13);
    sortHand(p.hand);
    p.lastAction = null;
  });
  room.table = null;            // {playerIdx, cards, combo}
  room.passCount = 0;
  room.playedCount = 0;
  room.firstPlay = true;
  room.roundWinner = null;
  room.roundResult = null;
  room.current = room.players.findIndex(p => p.hand.some(is3D));
  room.phase = 'playing';
  log(room, `第 ${room.round} 局開始！${room.players[room.current].name} 持有 ♦3 先出牌`);
  scheduleAI(room);
}

function nextIdx(room, i) { return (i + 1) % room.players.length; }

function endRound(room, winnerIdx) {
  const winner = room.players[winnerIdx];
  let gain = 0;
  const details = room.players.map((p, i) => {
    if (i === winnerIdx) return { name: p.name, remaining: 0, delta: 0 };
    const n = p.hand.length;
    const mult = n === 13 ? 3 : n >= 10 ? 2 : 1;
    const lose = n * mult;
    gain += lose;
    return { name: p.name, remaining: n, mult, delta: -lose };
  });
  details[winnerIdx].delta = gain;
  room.players.forEach((p, i) => p.score += details[i].delta);
  room.roundWinner = winner.name;
  room.roundResult = { winner: winner.name, details };
  room.phase = room.round >= 5 ? 'matchEnd' : 'roundEnd';
  log(room, `🏆 ${winner.name} 出完手牌，贏得第 ${room.round} 局（+${gain} 分）！`);
  if (room.phase === 'matchEnd') {
    const rank = [...room.players].sort((a, b) => b.score - a.score);
    log(room, `🎉 五局結束！冠軍是 ${rank[0].name}（${rank[0].score} 分）`);
  }
}

/* Apply a validated play/pass. Returns error string or null. */
function applyPlay(room, idx, cardIds) {
  const p = room.players[idx];
  if (room.phase !== 'playing') return '目前不能出牌';
  if (room.current !== idx) return '還沒輪到你';
  if (cardIds === null) { // pass
    if (!room.table || room.table.playerIdx === idx) return '你是領出者，不能不要';
    p.lastAction = 'pass';
    room.passCount++;
    log(room, `${p.name}：不要（Pass）`);
    if (room.passCount >= 3) {
      room.current = room.table.playerIdx;
      room.table = null;
      room.passCount = 0;
      room.players.forEach(x => x.lastAction = null);
      log(room, `其他三家都不要，由 ${room.players[room.current].name} 自由領出`);
    } else {
      room.current = nextIdx(room, idx);
    }
    scheduleAI(room);
    return null;
  }
  if (!Array.isArray(cardIds) || cardIds.length === 0) return '請先選牌';
  const cards = [];
  for (const id of cardIds) {
    const c = p.hand.find(x => x.id === id);
    if (!c) return '你沒有這張牌';
    if (cards.some(x => x.id === id)) return '重複選牌';
    cards.push(c);
  }
  const combo = detectCombo(cards);
  if (!combo) return '這不是合法牌型（單張／對子／三條／五張牌型）';
  if (room.firstPlay && !cards.some(is3D)) return '第一手必須包含 ♦3';
  if (room.table && room.table.playerIdx !== idx && !beats(combo, room.table.combo))
    return `必須出相同張數且更大的牌（桌面是${room.table.combo.name}）`;
  // commit
  p.hand = p.hand.filter(c => !cardIds.includes(c.id));
  room.playedCount += cards.length;
  room.table = { playerIdx: idx, cards: [...cards].sort((a, b) => a.rank - b.rank || a.suit - b.suit), combo };
  room.passCount = 0;
  room.firstPlay = false;
  p.lastAction = 'play';
  log(room, `${p.name} 出了${combo.name}：${room.table.cards.map(cardName).join(' ')}`);
  if (p.hand.length === 0) { endRound(room, idx); return null; }
  room.current = nextIdx(room, idx);
  scheduleAI(room);
  return null;
}

/* ---------------- AI ---------------- */
function comboCost(cand, hand) {
  // lower = cheaper to play
  const ranks = cand.cards.map(c => c.rank);
  let cost = Math.max(...ranks) * 4 + cand.combo.strength[0];
  if (ranks.includes(15)) cost += 26;          // conserve 2s
  if (ranks.includes(14)) cost += 8;           // conserve Aces a bit
  if (cand.combo.count === 5) cost += cand.combo.typeRank * 6; // don't waste big 5-card hands
  return cost;
}
function aiChoose(room, idx) {
  const p = room.players[idx];
  const hand = p.hand;
  const tableCombo = (room.table && room.table.playerIdx !== idx) ? room.table.combo : null;
  const cands = generateCandidates(hand, tableCombo, room.firstPlay);
  if (cands.length === 0) return null; // pass
  // empty the hand if possible
  const finisher = cands.find(c => c.cards.length === hand.length);
  if (finisher) return finisher;
  const nextP = room.players[nextIdx(room, idx)];
  if (!tableCombo) {
    // leading: shed many low cards; if next player has 1 card, lead high single/pair
    if (nextP.hand.length === 1) {
      const singles = cands.filter(c => c.combo.count === 1).sort((a, b) => cmpArr(b.combo.strength, a.combo.strength));
      const multi = cands.filter(c => c.combo.count >= 2).sort((a, b) => comboCost(a, hand) - comboCost(b, hand));
      if (multi.length && hand.length > 2) return multi[0];
      if (singles.length) return singles[0];
    }
    const scored = cands.map(c => {
      let s = comboCost(c, hand) - c.cards.length * 14; // prefer shedding
      if (c.combo.count === 1 && c.cards[0].rank >= 14 && hand.length > 4) s += 40;
      return { c, s };
    }).sort((a, b) => a.s - b.s);
    return scored[0].c;
  }
  // following: lowest winning combo, with some conservation
  const sorted = [...cands].sort((a, b) => comboCost(a, hand) - comboCost(b, hand));
  const best = sorted[0];
  const tablePlayer = room.players[room.table.playerIdx];
  const urgent = tablePlayer.hand.length <= 2 || nextP.hand.length === 1 || hand.length <= 5;
  if (!urgent && best.cards.some(c => c.rank === 15) && hand.length > 8 && best.combo.count < 5)
    return null; // save the 2 for later
  if (!urgent && best.combo.count === 5 && best.combo.typeRank >= 4 && tableCombo.typeRank <= 2 && hand.length > 9)
    return null; // don't waste 鐵支/同花順 on a small straight/flush early
  return best;
}
function scheduleAI(room) {
  if (room.phase !== 'playing') return;
  const cur = room.players[room.current];
  if (!cur || !cur.isAI) return;
  if (room.aiTimer) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    if (!rooms.has(room.code) || room.phase !== 'playing') return;
    const idx = room.current;
    const p = room.players[idx];
    if (!p || !p.isAI) return;
    let choice = null;
    try { choice = aiChoose(room, idx); } catch (e) { choice = null; }
    if (choice) {
      const err = applyPlay(room, idx, choice.cards.map(c => c.id));
      if (err) { // fallback: pass or lowest single lead
        if (room.table && room.table.playerIdx !== idx) applyPlay(room, idx, null);
        else {
          const low = [...p.hand].sort((a, b) => a.rank - b.rank || a.suit - b.suit)
            .find(c => !room.firstPlay || is3D(c)) || p.hand[0];
          if (low) applyPlay(room, idx, [low.id]);
        }
      }
    } else {
      const err = applyPlay(room, idx, null);
      if (err) { // cannot pass (leading) -> play lowest legal
        const cands = generateCandidates(p.hand, null, room.firstPlay);
        if (cands.length) applyPlay(room, idx, cands[0].cards.map(c => c.id));
      }
    }
    scheduleAI(room);
  }, AI_DELAY());
  if (room.aiTimer.unref) room.aiTimer.unref();
}

/* ---------------- state view ---------------- */
function publicState(room, me) {
  return {
    roomCode: room.code,
    phase: room.phase,
    round: room.round,
    totalRounds: 5,
    version: room.version,
    hostId: room.hostId,
    youId: me ? me.id : null,
    isHost: !!me && me.id === room.hostId,
    currentId: room.phase === 'playing' ? room.players[room.current].id : null,
    firstPlay: room.firstPlay,
    playedCount: room.playedCount || 0,
    players: room.players.map((p, i) => ({
      id: p.id, name: p.name, isAI: p.isAI, isHost: p.id === room.hostId,
      cardCount: p.hand ? p.hand.length : 0, score: p.score,
      isCurrent: room.phase === 'playing' && room.current === i,
      lastAction: p.lastAction || null,
    })),
    yourHand: me && me.hand ? me.hand : [],
    table: room.table ? {
      playerId: room.players[room.table.playerIdx].id,
      playerName: room.players[room.table.playerIdx].name,
      cards: room.table.cards,
      combo: room.table.combo,
    } : null,
    roundResult: room.roundResult || null,
    rankings: room.phase === 'matchEnd'
      ? [...room.players].sort((a, b) => b.score - a.score).map(p => ({ name: p.name, score: p.score, isAI: p.isAI }))
      : null,
    log: room.log.slice(-20),
  };
}

/* ---------------- HTTP ---------------- */
const rateMap = new Map(); // ip -> [timestamps]
function rateLimited(ip) {
  const now = Date.now();
  const arr = (rateMap.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now);
  rateMap.set(ip, arr);
  if (rateMap.size > 5000) rateMap.clear();
  return arr.length > 2400; // generous: polling every 1.5s = 40/min
}
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.updatedAt > 2 * 60 * 60 * 1000) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', ch => {
      size += ch.length;
      if (size > 16 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(ch);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
const cleanName = n => String(n || '').trim().slice(0, 12) || '玩家';

function addPlayer(room, name, isAI) {
  const p = {
    id: crypto.randomBytes(6).toString('hex'),
    token: crypto.randomBytes(16).toString('hex'),
    name, isAI: !!isAI, hand: [], score: 0, lastAction: null, lastSeen: Date.now(),
  };
  room.players.push(p);
  return p;
}
function fillAI(room) {
  while (room.players.length < 4) {
    addPlayer(room, AI_NAMES[aiNameIdx++ % AI_NAMES.length], true);
  }
}

function createHandler() {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(CLIENT_HTML);
      }
      const ip = clientIp(req) || 'unknown';
      if (rateLimited(ip)) return sendJSON(res, 429, { error: '太頻繁了，請稍候' });

      const parts = pathname.split('/').filter(Boolean); // ['api','rooms',...]
      if (parts[0] !== 'api' || parts[1] !== 'rooms') return sendJSON(res, 404, { error: 'not found' });

      if (req.method === 'POST' && parts.length === 2) {
        const body = await readBody(req);
        const room = {
          code: newCode(), players: [], phase: 'lobby', round: 1,
          current: 0, table: null, passCount: 0, firstPlay: false,
          playedCount: 0, log: [], version: 0, updatedAt: Date.now(),
          hostId: null, aiTimer: null, roundResult: null, roundWinner: null,
        };
        const host = addPlayer(room, cleanName(body.nickname), false);
        room.hostId = host.id;
        rooms.set(room.code, room);
        log(room, `${host.name} 建立了房間`);
        return sendJSON(res, 200, { roomCode: room.code, playerId: host.id, token: host.token });
      }

      const code = (parts[2] || '').toUpperCase();
      const room = rooms.get(code);
      if (!room) return sendJSON(res, 404, { error: '找不到房間，請確認代碼' });
      const action = parts[3] || '';

      if (req.method === 'GET' && action === 'state') {
        const token = url.searchParams.get('token') || '';
        const me = room.players.find(p => p.token === token) || null;
        if (me) me.lastSeen = Date.now();
        room.updatedAt = Date.now(); // 輪詢也算活動，避免長局被閒置淘汰
        return sendJSON(res, 200, publicState(room, me));
      }
      if (req.method !== 'POST') return sendJSON(res, 405, { error: 'method not allowed' });
      const body = await readBody(req);

      if (action === 'join') {
        // 暱稱回收: 同名真人玩家離線逾 30 秒時, 用原暱稱重新加入即可回到座位
        const reclaimName = cleanName(body.nickname);
        const reclaim = room.players.find(p => !p.isAI && p.name === reclaimName && (!p.lastSeen || Date.now() - p.lastSeen > 30000));
        if (reclaim) {
          reclaim.lastSeen = Date.now();
          log(room, reclaim.name + ' 重新連線回到座位');
          return sendJSON(res, 200, { roomCode: room.code, playerId: reclaim.id, token: reclaim.token, rejoined: true });
        }
        if (room.phase !== 'lobby') return sendJSON(res, 400, { error: '遊戲已經開始了' });
        if (room.players.length >= 4) return sendJSON(res, 400, { error: '房間已滿（4 人）' });
        const p = addPlayer(room, cleanName(body.nickname), false);
        log(room, `${p.name} 加入房間`);
        return sendJSON(res, 200, { roomCode: room.code, playerId: p.id, token: p.token });
      }

      const me = room.players.find(p => p.token === body.token);
      if (!me) return sendJSON(res, 403, { error: '身分驗證失敗，請重新加入' });
      me.lastSeen = Date.now();
      const myIdx = room.players.indexOf(me);
      const isHost = me.id === room.hostId;

      if (action === 'ai') {
        if (!isHost) return sendJSON(res, 403, { error: '只有房主可以加 AI' });
        if (room.phase !== 'lobby') return sendJSON(res, 400, { error: '遊戲已經開始了' });
        if (room.players.length >= 4) return sendJSON(res, 400, { error: '房間已滿（4 人）' });
        const p = addPlayer(room, AI_NAMES[aiNameIdx++ % AI_NAMES.length], true);
        log(room, `${p.name} 加入（AI 補位）`);
        return sendJSON(res, 200, publicState(room, me));
      }
      if (action === 'start') {
        if (!isHost) return sendJSON(res, 403, { error: '只有房主可以開始' });
        if (room.phase !== 'lobby') return sendJSON(res, 400, { error: '遊戲已經開始了' });
        fillAI(room); // auto-fill to 4 seats
        room.round = 1;
        room.players.forEach(p => p.score = 0);
        dealRound(room);
        return sendJSON(res, 200, publicState(room, me));
      }
      if (action === 'play') {
        if (!body.pass && !Array.isArray(body.cards))
          return sendJSON(res, 400, { error: '請先選牌，或按「不要」' });
        const err = body.pass ? applyPlay(room, myIdx, null)
          : applyPlay(room, myIdx, body.cards.map(Number));
        if (err) return sendJSON(res, 400, { error: err });
        return sendJSON(res, 200, publicState(room, me));
      }
      if (action === 'next') {
        if (!isHost) return sendJSON(res, 403, { error: '只有房主可以開始下一局' });
        if (room.phase !== 'roundEnd') return sendJSON(res, 400, { error: '目前不能開始下一局' });
        room.round++;
        dealRound(room);
        return sendJSON(res, 200, publicState(room, me));
      }
      if (action === 'rematch') {
        if (!isHost) return sendJSON(res, 403, { error: '只有房主可以再來一場' });
        if (room.phase !== 'matchEnd' && room.phase !== 'roundEnd')
          return sendJSON(res, 400, { error: '比賽還沒結束' });
        room.round = 1;
        room.players.forEach(p => p.score = 0);
        dealRound(room);
        log(room, '再來一場！分數歸零');
        return sendJSON(res, 200, publicState(room, me));
      }
      return sendJSON(res, 404, { error: 'not found' });
    } catch (e) {
      return sendJSON(res, 500, { error: '伺服器錯誤：' + e.message });
    }
  };
}

if (require.main === module) {
  const port = parseInt(process.env.PORT || '8801', 10);
  const host = (process.env.HOST || process.env.RENDER) ? '0.0.0.0' : '127.0.0.1';
  http.createServer(createHandler()).listen(port, host, () => {
    console.log(`大老二 Big Two listening on http://${host}:${port}`);
  });
}

module.exports = {
  createHandler,
  _internals: { detectCombo, beats, generateCandidates, makeCard, cardFromId, is3D, TYPE_NAME },
};
