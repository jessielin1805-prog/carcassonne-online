// 璀璨寶石 (Splendor 風格寶石商人遊戲) 線上對戰伺服器 — Node.js, 僅使用內建模組
// 啟動: node server.js   (PORT 環境變數可指定埠號, 預設 8794)
// HOST 環境變數或 RENDER 環境存在時綁定 0.0.0.0, 否則綁定 127.0.0.1
// 匯出 createHandler() 可掛載到其他伺服器的子路徑 (client 使用相對路徑 fetch)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 常數 ----------
const COLORS = ['white', 'blue', 'green', 'red', 'black'];
const COLOR_NAMES = { white: '鑽石', blue: '藍寶石', green: '祖母綠', red: '紅寶石', black: '縞瑪瑙', gold: '黃金' };
const SUPPLY_BY_PLAYERS = { 2: 4, 3: 5, 4: 7 }; // 每色籌碼數; 黃金永遠 5
const GOLD_SUPPLY = 5;
const TOKEN_LIMIT = 10;
const MAX_RESERVED = 3;
const WIN_PRESTIGE = 15;
const AI_NAMES = ['AI 珠寶匠', 'AI 鑑定師', 'AI 寶石獵人'];
const MAX_ROOMS = 200;

class GameError extends Error {
  constructor(msg, status) { super(msg); this.status = status || 400; }
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function zeroTokens() { return { white: 0, blue: 0, green: 0, red: 0, black: 0, gold: 0 }; }
function zeroBonus() { return { white: 0, blue: 0, green: 0, red: 0, black: 0 }; }
function tokenTotal(t) { return COLORS.reduce((s, c) => s + t[c], 0) + t.gold; }

// ---------- 牌組生成 (演算法生成, 非原版牌組) ----------
// 每階每種獎勵色張數相等; 費用以「相對獎勵色的偏移」樣板旋轉生成, 保證顏色平衡。
// 偏移 0 = 與獎勵同色, 1..4 = 其他四色 (依 COLORS 順序循環)。
// T1 x40 (每色 8): 聲望 5x1 + 35x0, 費用總和 3-5
// T2 x30 (每色 6): 聲望 5x3 + 10x2 + 15x1, 費用總和 5-8
// T3 x20 (每色 4): 聲望 5x5 + 10x4 + 5x3, 費用總和 8-14 (單色重費用)
const TIER_PATTERNS = {
  1: [
    { prestige: 1, cost: [[1, 4]] },
    { prestige: 0, cost: [[1, 1], [2, 1], [3, 1]] },
    { prestige: 0, cost: [[1, 2], [2, 1]] },
    { prestige: 0, cost: [[1, 1], [2, 2], [0, 1]] },
    { prestige: 0, cost: [[1, 2], [3, 2]] },
    { prestige: 0, cost: [[2, 3]] },
    { prestige: 0, cost: [[1, 1], [2, 1], [3, 1], [4, 1]] },
    { prestige: 0, cost: [[1, 2], [2, 1], [4, 2]] },
  ],
  2: [
    { prestige: 3, cost: [[1, 6]] },
    { prestige: 2, cost: [[1, 5]] },
    { prestige: 2, cost: [[1, 3], [2, 2], [3, 2]] },
    { prestige: 1, cost: [[1, 2], [2, 2], [0, 3]] },
    { prestige: 1, cost: [[1, 3], [3, 3]] },
    { prestige: 1, cost: [[1, 4], [2, 2]] },
  ],
  3: [
    { prestige: 5, cost: [[1, 7], [2, 3]] },
    { prestige: 4, cost: [[1, 7], [0, 1]] },
    { prestige: 4, cost: [[1, 6], [2, 3], [3, 3]] },
    { prestige: 3, cost: [[1, 5], [2, 3], [3, 3], [4, 3]] },
  ],
};
let cardSeq = 0;
function buildDecks() {
  const decks = { 1: [], 2: [], 3: [] };
  for (const tier of [1, 2, 3]) {
    COLORS.forEach((bonus, bi) => {
      for (const pat of TIER_PATTERNS[tier]) {
        const cost = {};
        for (const [off, n] of pat.cost) cost[COLORS[(bi + off) % 5]] = n;
        decks[tier].push({ id: 'c' + (++cardSeq), tier, bonus, prestige: pat.prestige, cost });
      }
    });
    shuffle(decks[tier]);
  }
  return decks;
}
// 貴族 x10: 5 張 4+4 (相鄰色對), 5 張 3+3+3 (循環三色); 每張 3 聲望
function buildNobles() {
  const nobles = [];
  for (let i = 0; i < 5; i++) {
    const req = {};
    req[COLORS[i]] = 4; req[COLORS[(i + 1) % 5]] = 4;
    nobles.push({ id: 'n' + i, prestige: 3, req });
  }
  for (let i = 0; i < 5; i++) {
    const req = {};
    req[COLORS[i]] = 3; req[COLORS[(i + 1) % 5]] = 3; req[COLORS[(i + 2) % 5]] = 3;
    nobles.push({ id: 'n' + (5 + i), prestige: 3, req });
  }
  return shuffle(nobles);
}

// ---------- 房間 ----------
const rooms = new Map();
function newPlayer(name, isAI) {
  return {
    id: crypto.randomBytes(4).toString('hex'),
    token: isAI ? null : crypto.randomBytes(12).toString('hex'),
    name, isAI: !!isAI, lastSeen: Date.now(),
    tokens: zeroTokens(), bonus: zeroBonus(), prestige: 0,
    reserved: [], devCount: 0, nobles: [], wins: 0,
  };
}
function newRoom(hostName) {
  if (rooms.size >= MAX_ROOMS) return null;
  let code;
  do { code = Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[crypto.randomInt(31)]).join(''); }
  while (rooms.has(code));
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host], phase: 'lobby',
    supply: zeroTokens(), decks: { 1: [], 2: [], 3: [] },
    market: { 1: [], 2: [], 3: [] }, nobles: [],
    turnIdx: 0, turnCount: 0, pending: null,
    finalTriggered: false, winners: [], log: [],
    aiTimer: null, aiDelayMs: 800, lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, host.name + ' 建立了房間');
  return { room, player: host };
}
function log(room, text) {
  room.log.push({ t: Date.now(), text });
  if (room.log.length > 200) room.log.splice(0, room.log.length - 200);
}
function resetPlayerForGame(p) {
  p.tokens = zeroTokens(); p.bonus = zeroBonus(); p.prestige = 0;
  p.reserved = []; p.devCount = 0; p.nobles = [];
}
function startGame(room) {
  const n = room.players.length;
  room.supply = zeroTokens();
  for (const c of COLORS) room.supply[c] = SUPPLY_BY_PLAYERS[n];
  room.supply.gold = GOLD_SUPPLY;
  room.decks = buildDecks();
  room.market = { 1: [], 2: [], 3: [] };
  for (const tier of [1, 2, 3])
    for (let i = 0; i < 4; i++) room.market[tier].push(room.decks[tier].pop());
  room.nobles = buildNobles().slice(0, n + 1);
  for (const p of room.players) resetPlayerForGame(p);
  room.turnIdx = 0; room.turnCount = 0; room.pending = null;
  room.finalTriggered = false; room.winners = [];
  room.phase = 'playing';
  log(room, '遊戲開始!先達到 ' + WIN_PRESTIGE + ' 聲望者觸發最後一輪。');
  scheduleAI(room);
}
function rematch(room) {
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  room.phase = 'lobby'; room.pending = null; room.winners = [];
  room.market = { 1: [], 2: [], 3: [] }; room.decks = { 1: [], 2: [], 3: [] };
  room.nobles = []; room.supply = zeroTokens();
  for (const p of room.players) resetPlayerForGame(p); // wins 累計保留
  log(room, '房主重開了比賽，回到大廳');
}

// ---------- 付款 / 合法性 ----------
function paymentFor(player, card) {
  // 回傳 {pay:{color:n,gold:n}, goldNeeded} 或 null (買不起)
  const pay = zeroTokens();
  let goldNeeded = 0;
  for (const c of COLORS) {
    const need = Math.max(0, (card.cost[c] || 0) - player.bonus[c]);
    const use = Math.min(player.tokens[c], need);
    pay[c] = use;
    goldNeeded += need - use;
  }
  if (goldNeeded > player.tokens.gold) return null;
  pay.gold = goldNeeded;
  return pay;
}
function costText(card) {
  return COLORS.filter(c => card.cost[c]).map(c => COLOR_NAMES[c] + card.cost[c]).join('、');
}
function eligibleNobles(room, player) {
  return room.nobles.filter(nb => COLORS.every(c => player.bonus[c] >= (nb.req[c] || 0)));
}
function hasAnyLegalAction(room, player) {
  if (COLORS.some(c => room.supply[c] > 0)) return true; // 可拿籌碼
  if (player.reserved.length < MAX_RESERVED &&
      [1, 2, 3].some(t => room.market[t].length || room.decks[t].length)) return true;
  const buyable = [1, 2, 3].some(t => room.market[t].some(card => paymentFor(player, card))) ||
    player.reserved.some(card => paymentFor(player, card));
  return buyable;
}

// ---------- 回合流程 ----------
function currentActor(room) {
  if (room.phase !== 'playing') return null;
  if (room.pending) return room.players.find(p => p.id === room.pending.playerId) || null;
  return room.players[room.turnIdx];
}
function afterAction(room, player) {
  // 1) 籌碼上限
  const total = tokenTotal(player.tokens);
  if (total > TOKEN_LIMIT) {
    room.pending = { type: 'discard', playerId: player.id, excess: total - TOKEN_LIMIT };
    log(room, player.name + ' 籌碼超過 ' + TOKEN_LIMIT + ' 枚，必須歸還 ' + (total - TOKEN_LIMIT) + ' 枚');
    scheduleAI(room);
    return;
  }
  nobleStep(room, player);
}
function nobleStep(room, player) {
  const eligible = eligibleNobles(room, player);
  if (eligible.length === 1) {
    claimNoble(room, player, eligible[0]);
    endTurn(room, player);
  } else if (eligible.length > 1) {
    room.pending = { type: 'noble', playerId: player.id, options: eligible.map(n => n.id) };
    log(room, player.name + ' 同時吸引了 ' + eligible.length + ' 位貴族，必須選擇一位');
    scheduleAI(room);
  } else {
    endTurn(room, player);
  }
}
function claimNoble(room, player, noble) {
  room.nobles = room.nobles.filter(n => n.id !== noble.id);
  player.nobles.push(noble);
  player.prestige += noble.prestige;
  log(room, '👑 貴族拜訪 ' + player.name + '，+' + noble.prestige + ' 聲望(目前 ' + player.prestige + ')');
}
function endTurn(room, player) {
  room.pending = null;
  if (!room.finalTriggered && player.prestige >= WIN_PRESTIGE) {
    room.finalTriggered = true;
    log(room, '🏁 ' + player.name + ' 達到 ' + player.prestige + ' 聲望!本輪打完結算(每人回合數相同)');
  }
  const isLast = room.turnIdx === room.players.length - 1;
  room.turnCount++;
  if (room.finalTriggered && isLast) return finishGame(room);
  room.turnIdx = (room.turnIdx + 1) % room.players.length;
  scheduleAI(room);
}
function finishGame(room) {
  room.phase = 'finished';
  room.pending = null;
  const maxPrestige = Math.max(...room.players.map(p => p.prestige));
  let winners = room.players.filter(p => p.prestige === maxPrestige);
  if (winners.length > 1) {
    const minDev = Math.min(...winners.map(p => p.devCount));
    winners = winners.filter(p => p.devCount === minDev);
  }
  room.winners = winners.map(p => p.id);
  for (const w of winners) w.wins++;
  log(room, '🏆 遊戲結束!獲勝者:' + winners.map(w => w.name + '(' + w.prestige + ' 聲望)').join('、'));
}

// ---------- 玩家行動 ----------
function applyAction(room, player, body) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  const actor = currentActor(room);
  if (!actor || actor.id !== player.id) throw new GameError('還沒輪到你');
  const type = body && body.type;

  // 待處理階段: 歸還籌碼 / 選貴族
  if (room.pending) {
    if (room.pending.type === 'discard') {
      if (type !== 'discard') throw new GameError('請先歸還超額籌碼');
      const tokens = body.tokens || {};
      let sum = 0;
      for (const c of [...COLORS, 'gold']) {
        const n = tokens[c] || 0;
        if (!Number.isInteger(n) || n < 0) throw new GameError('歸還數量不正確');
        if (n > player.tokens[c]) throw new GameError('你沒有那麼多' + COLOR_NAMES[c] + '籌碼');
        sum += n;
      }
      if (sum !== room.pending.excess) throw new GameError('必須剛好歸還 ' + room.pending.excess + ' 枚');
      for (const c of [...COLORS, 'gold']) {
        player.tokens[c] -= (tokens[c] || 0);
        room.supply[c] += (tokens[c] || 0);
      }
      log(room, player.name + ' 歸還了 ' + sum + ' 枚籌碼');
      room.pending = null;
      nobleStep(room, player);
      return;
    }
    if (room.pending.type === 'noble') {
      if (type !== 'noble') throw new GameError('請先選擇一位貴族');
      const noble = room.nobles.find(n => n.id === body.nobleId);
      if (!noble || !room.pending.options.includes(noble.id)) throw new GameError('不能選擇這位貴族');
      room.pending = null;
      claimNoble(room, player, noble);
      endTurn(room, player);
      return;
    }
  }

  if (type === 'take') {
    const colors = body.colors;
    if (!Array.isArray(colors) || !colors.length || colors.some(c => !COLORS.includes(c)))
      throw new GameError('拿取的寶石不正確');
    if (colors.length === 2 && colors[0] === colors[1]) {
      const c = colors[0];
      if (room.supply[c] < 4) throw new GameError('同色拿 2 枚需要供應區至少有 4 枚');
      room.supply[c] -= 2; player.tokens[c] += 2;
      log(room, player.name + ' 拿了 2 枚' + COLOR_NAMES[c]);
    } else {
      if (new Set(colors).size !== colors.length) throw new GameError('拿不同色時不能重複');
      const available = COLORS.filter(c => room.supply[c] > 0);
      const must = Math.min(3, available.length);
      if (colors.length !== must)
        throw new GameError('必須拿 ' + must + ' 種不同寶石(供應區現有 ' + available.length + ' 種)');
      for (const c of colors) {
        if (room.supply[c] <= 0) throw new GameError(COLOR_NAMES[c] + '供應區已空');
      }
      for (const c of colors) { room.supply[c]--; player.tokens[c]++; }
      log(room, player.name + ' 拿了 ' + colors.map(c => COLOR_NAMES[c]).join('、'));
    }
    afterAction(room, player);
    return;
  }

  if (type === 'reserve') {
    const tier = body.tier, index = body.index;
    if (![1, 2, 3].includes(tier)) throw new GameError('階級不正確');
    if (player.reserved.length >= MAX_RESERVED) throw new GameError('保留區已滿(最多 ' + MAX_RESERVED + ' 張)');
    let card;
    if (index === -1) {
      if (!room.decks[tier].length) throw new GameError('該階牌堆已空');
      card = room.decks[tier].pop();
      log(room, player.name + ' 保留了第 ' + tier + ' 階牌堆頂的牌');
    } else {
      if (!Number.isInteger(index) || index < 0 || index >= room.market[tier].length)
        throw new GameError('市場上沒有這張牌');
      card = room.market[tier].splice(index, 1)[0];
      if (room.decks[tier].length) room.market[tier].push(room.decks[tier].pop());
      log(room, player.name + ' 保留了第 ' + tier + ' 階' + COLOR_NAMES[card.bonus] + '卡(' + card.prestige + ' 聲望)');
    }
    player.reserved.push(card);
    if (room.supply.gold > 0) {
      room.supply.gold--; player.tokens.gold++;
      log(room, player.name + ' 獲得 1 枚黃金(萬用)');
    }
    afterAction(room, player);
    return;
  }

  if (type === 'buy') {
    let card, remove;
    if (body.source === 'reserved') {
      const idx = body.index;
      if (!Number.isInteger(idx) || idx < 0 || idx >= player.reserved.length)
        throw new GameError('保留區沒有這張牌');
      card = player.reserved[idx];
      remove = () => player.reserved.splice(idx, 1);
    } else if (body.source === 'market') {
      const tier = body.tier, idx = body.index;
      if (![1, 2, 3].includes(tier) || !Number.isInteger(idx) || idx < 0 || idx >= room.market[tier].length)
        throw new GameError('市場上沒有這張牌');
      card = room.market[tier][idx];
      remove = () => {
        room.market[tier].splice(idx, 1);
        if (room.decks[tier].length) room.market[tier].push(room.decks[tier].pop());
      };
    } else throw new GameError('購買來源不正確');
    const pay = paymentFor(player, card);
    if (!pay) throw new GameError('籌碼不足，買不起這張牌(費用 ' + costText(card) + ')');
    for (const c of [...COLORS, 'gold']) {
      player.tokens[c] -= pay[c];
      room.supply[c] += pay[c];
    }
    remove();
    player.bonus[card.bonus]++;
    player.prestige += card.prestige;
    player.devCount++;
    log(room, player.name + ' 買下第 ' + card.tier + ' 階' + COLOR_NAMES[card.bonus] +
      '卡(+' + card.prestige + ' 聲望，目前 ' + player.prestige + ')');
    afterAction(room, player);
    return;
  }

  if (type === 'pass') {
    if (hasAnyLegalAction(room, player)) throw new GameError('還有可以做的行動，不能跳過');
    log(room, player.name + ' 無法行動，跳過本回合');
    afterAction(room, player);
    return;
  }

  throw new GameError('未知的行動類型');
}

// ---------- AI ----------
function bonusValue(room, player, color) {
  // 該色獎勵對市場牌與貴族需求的幫助
  let v = 0;
  for (const tier of [1, 2, 3]) for (const card of room.market[tier])
    if ((card.cost[color] || 0) > player.bonus[color]) v += 0.25 + card.prestige * 0.15;
  for (const nb of room.nobles)
    if ((nb.req[color] || 0) > player.bonus[color]) v += 1.2;
  return v;
}
function missingFor(player, card) {
  // 還差幾枚籌碼 (黃金可抵)
  let miss = 0;
  const deficit = {};
  for (const c of COLORS) {
    const need = Math.max(0, (card.cost[c] || 0) - player.bonus[c]);
    deficit[c] = Math.max(0, need - player.tokens[c]);
    miss += deficit[c];
  }
  miss = Math.max(0, miss - player.tokens.gold);
  return { miss, deficit };
}
function aiChoose(room, player) {
  // 待處理: 歸還 / 貴族
  if (room.pending && room.pending.playerId === player.id) {
    if (room.pending.type === 'noble') return { type: 'noble', nobleId: room.pending.options[0] };
    if (room.pending.type === 'discard') {
      const tokens = {};
      let left = room.pending.excess;
      // 先還最沒用的: 持有多、獎勵已高、市場少需求; 黃金最後
      const sorted = [...COLORS].sort((a, b) =>
        (player.tokens[b] - bonusValue(room, player, b)) - (player.tokens[a] - bonusValue(room, player, a)));
      for (const c of sorted) {
        if (!left) break;
        const give = Math.min(player.tokens[c], left);
        if (give) { tokens[c] = give; left -= give; }
      }
      if (left) tokens.gold = left;
      return { type: 'discard', tokens };
    }
  }

  const allCards = [];
  for (const tier of [1, 2, 3]) room.market[tier].forEach((card, index) =>
    allCards.push({ card, source: 'market', tier, index }));
  player.reserved.forEach((card, index) => allCards.push({ card, source: 'reserved', index }));

  const leader = room.players.filter(p => p.id !== player.id)
    .sort((a, b) => b.prestige - a.prestige)[0];

  // 1) 買牌評估
  let bestBuy = null;
  for (const entry of allCards) {
    if (!paymentFor(player, entry.card)) continue;
    const score = entry.card.prestige * 3 + bonusValue(room, player, entry.card.bonus) +
      entry.card.tier * 0.4 + (entry.source === 'reserved' ? 0.5 : 0);
    if (!bestBuy || score > bestBuy.score) bestBuy = { ...entry, score };
  }
  const total = tokenTotal(player.tokens);
  if (bestBuy && (bestBuy.card.prestige > 0 || bestBuy.score >= 2.2 || total >= 8 || player.devCount < 5)) {
    return { type: 'buy', source: bestBuy.source, tier: bestBuy.tier, index: bestBuy.index };
  }

  // 2) 目標牌: 價值高、缺得少
  let target = null;
  for (const entry of allCards) {
    const { miss, deficit } = missingFor(player, entry.card);
    if (miss === 0) continue;
    const score = entry.card.prestige * 2.6 + bonusValue(room, player, entry.card.bonus) - miss * 0.9;
    if (!target || score > target.score) target = { ...entry, miss, deficit, score };
  }

  // 3) 保留: 高聲望目標快買得起, 或領先者買得起的高分牌
  if (player.reserved.length < MAX_RESERVED) {
    if (target && target.source === 'market' && target.card.prestige >= 3 && target.miss <= 3 &&
        (room.supply.gold > 0 || total >= 9)) {
      return { type: 'reserve', tier: target.tier, index: target.index };
    }
    if (leader && leader.prestige >= 10) {
      for (const tier of [3, 2]) {
        const idx = room.market[tier].findIndex(card =>
          card.prestige >= 3 && paymentFor(leader, card) && !paymentFor(player, card));
        if (idx >= 0) return { type: 'reserve', tier, index: idx };
      }
    }
  }

  // 4) 拿籌碼朝目標前進
  const available = COLORS.filter(c => room.supply[c] > 0);
  if (available.length) {
    const deficitColors = target
      ? COLORS.filter(c => target.deficit[c] > 0 && room.supply[c] > 0)
          .sort((a, b) => target.deficit[b] - target.deficit[a])
      : [];
    if (deficitColors.length === 1 && target.deficit[deficitColors[0]] >= 2 &&
        room.supply[deficitColors[0]] >= 4 && total <= 8) {
      return { type: 'take', colors: [deficitColors[0], deficitColors[0]] };
    }
    const must = Math.min(3, available.length);
    const picks = [...deficitColors];
    for (const c of available.sort((a, b) => bonusValue(room, player, b) - bonusValue(room, player, a)))
      if (!picks.includes(c)) picks.push(c);
    return { type: 'take', colors: picks.slice(0, must) };
  }

  // 5) 沒籌碼可拿: 買任何買得起的 / 保留 / 跳過
  if (bestBuy) return { type: 'buy', source: bestBuy.source, tier: bestBuy.tier, index: bestBuy.index };
  if (player.reserved.length < MAX_RESERVED) {
    for (const tier of [3, 2, 1]) {
      if (room.market[tier].length) return { type: 'reserve', tier, index: 0 };
      if (room.decks[tier].length) return { type: 'reserve', tier, index: -1 };
    }
  }
  return { type: 'pass' };
}
function aiStep(room) {
  const actor = currentActor(room);
  if (!actor || !actor.isAI) return false;
  applyAction(room, actor, aiChoose(room, actor));
  return true;
}
function scheduleAI(room) {
  if (room.aiTimer) return;
  const actor = currentActor(room);
  if (!actor || !actor.isAI) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiStep(room); } catch (e) { console.error('AI 行動失敗:', e.message); }
    scheduleAI(room);
  }, room.aiDelayMs + crypto.randomInt(Math.min(400, room.aiDelayMs) + 1));
  if (room.aiTimer.unref) room.aiTimer.unref();
}

// ---------- 狀態 ----------
function publicCard(card) {
  return { id: card.id, tier: card.tier, bonus: card.bonus, prestige: card.prestige, cost: card.cost };
}
function publicState(room, you) {
  const actor = currentActor(room);
  const state = {
    roomCode: room.code, phase: room.phase, hostId: room.hostId,
    supply: room.supply,
    market: { 1: room.market[1].map(publicCard), 2: room.market[2].map(publicCard), 3: room.market[3].map(publicCard) },
    deckCounts: { 1: room.decks[1].length, 2: room.decks[2].length, 3: room.decks[3].length },
    nobles: room.nobles.map(n => ({ id: n.id, prestige: n.prestige, req: n.req })),
    turnPlayerId: room.phase === 'playing' ? room.players[room.turnIdx].id : null,
    actorId: actor ? actor.id : null,
    pending: room.pending ? { type: room.pending.type, playerId: room.pending.playerId,
      excess: room.pending.excess || 0, options: room.pending.options || [] } : null,
    finalTriggered: room.finalTriggered,
    winners: room.winners,
    players: room.players.map(p => ({
      id: p.id, name: p.name, isAI: p.isAI, isHost: p.id === room.hostId,
      tokens: p.tokens, bonus: p.bonus, prestige: p.prestige,
      devCount: p.devCount, reservedCount: p.reserved.length,
      nobles: p.nobles.map(n => ({ id: n.id, prestige: n.prestige, req: n.req })),
      wins: p.wins,
    })),
    log: room.log.slice(-60),
    you: null,
  };
  if (you) {
    const isActor = actor && actor.id === you.id;
    state.you = {
      id: you.id,
      reserved: you.reserved.map(publicCard),
      legal: isActor && !room.pending ? {
        affordableMarket: [1, 2, 3].flatMap(tier =>
          room.market[tier].map((card, index) => paymentFor(you, card) ? { tier, index } : null).filter(Boolean)),
        affordableReserved: you.reserved.map((card, index) => paymentFor(you, card) ? index : null).filter(i => i !== null),
        payments: {
          market: [1, 2, 3].map(tier => room.market[tier].map(card => paymentFor(you, card))),
          reserved: you.reserved.map(card => paymentFor(you, card)),
        },
        canReserve: you.reserved.length < MAX_RESERVED,
        canPass: !hasAnyLegalAction(room, you),
      } : null,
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
  const p = room.players.find(pl => pl.token && pl.token === token && !pl.isAI);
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

      const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|start|action|rematch|state)$/);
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
          const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 商人', true);
          room.players.push(ai);
          log(room, ai.name + ' 加入了房間');
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'start') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
          if (room.players.length < 2) throw new GameError('至少需要 2 位玩家（含 AI）才能開始');
          startGame(room);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'action') {
          applyAction(room, player, body);
          scheduleAI(room);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'rematch') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以重開比賽', 403);
          rematch(room);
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

// 閒置房間清理 (2 小時)
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > 2 * 3600 * 1000) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

const server = http.createServer(createHandler());
const PORT = Number(process.env.PORT) || 8794;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('璀璨寶石線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}
module.exports = {
  server, createHandler, rooms, newRoom, newPlayer, startGame, rematch,
  applyAction, aiChoose, aiStep, buildDecks, buildNobles, paymentFor,
  eligibleNobles, hasAnyLegalAction, publicState, currentActor, GameError,
  COLORS, COLOR_NAMES, SUPPLY_BY_PLAYERS, GOLD_SUPPLY, TOKEN_LIMIT,
  MAX_RESERVED, WIN_PRESTIGE, TIER_PATTERNS,
};
