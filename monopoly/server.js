// 地產大亨線上對戰伺服器 — Node.js, 僅使用內建模組 (http/fs/path/crypto)
// 台灣主題原創棋盤 (地名/牌面文字皆為原創), 標準地產交易遊戲結構
// 啟動: node server.js (PORT 環境變數可指定埠號, 預設 8796)
// HOST 環境變數或 RENDER 環境存在時綁定 0.0.0.0, 否則綁定 127.0.0.1
// 匯出 createHandler() 可掛載到其他伺服器的子路徑 (client 使用相對路徑 fetch)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 棋盤定義 (40 格) ----------
const GROUPS = [
  { name: '棕色', color: '#9c5a24' },
  { name: '淺藍', color: '#7ec8e3' },
  { name: '粉紅', color: '#ef7aa5' },
  { name: '橘色', color: '#f2762e' },
  { name: '紅色', color: '#e63946' },
  { name: '黃色', color: '#f2c705' },
  { name: '綠色', color: '#2a9d5c' },
  { name: '深藍', color: '#1d4e9e' },
];
// [位置, 名稱, 顏色組, 價格, 租金[空地,1房,2房,3房,4房,旅館], 每棟房屋成本]
const STREETS = [
  [1, '基隆廟口', 0, 60, [2, 10, 30, 90, 160, 250], 50],
  [3, '淡水老街', 0, 60, [4, 20, 60, 180, 320, 450], 50],
  [6, '九份山城', 1, 100, [6, 30, 90, 270, 400, 550], 50],
  [8, '十分瀑布', 1, 100, [6, 30, 90, 270, 400, 550], 50],
  [9, '野柳岬角', 1, 120, [8, 40, 100, 300, 450, 600], 50],
  [11, '逢甲夜市', 2, 140, [10, 50, 150, 450, 625, 750], 100],
  [13, '一中商圈', 2, 140, [10, 50, 150, 450, 625, 750], 100],
  [14, '草悟道', 2, 160, [12, 60, 180, 500, 700, 900], 100],
  [16, '安平古堡', 3, 180, [14, 70, 200, 550, 750, 950], 100],
  [18, '赤崁樓', 3, 180, [14, 70, 200, 550, 750, 950], 100],
  [19, '神農街', 3, 200, [16, 80, 220, 600, 800, 1000], 100],
  [21, '六合夜市', 4, 220, [18, 90, 250, 700, 875, 1050], 150],
  [23, '駁二特區', 4, 220, [18, 90, 250, 700, 875, 1050], 150],
  [24, '愛河河畔', 4, 240, [20, 100, 300, 750, 925, 1100], 150],
  [26, '墾丁大街', 5, 260, [22, 110, 330, 800, 975, 1150], 150],
  [27, '鵝鑾鼻燈塔', 5, 260, [22, 110, 330, 800, 975, 1150], 150],
  [29, '花蓮東大門', 5, 280, [24, 120, 360, 850, 1025, 1200], 150],
  [31, '日月潭', 6, 300, [26, 130, 390, 900, 1100, 1275], 200],
  [32, '阿里山', 6, 300, [26, 130, 390, 900, 1100, 1275], 200],
  [34, '太魯閣', 6, 320, [28, 150, 450, 1000, 1200, 1400], 200],
  [37, '西門町', 7, 350, [35, 175, 500, 1100, 1300, 1500], 200],
  [39, '信義商圈', 7, 400, [50, 200, 600, 1400, 1700, 2000], 200],
];
const STATIONS = [[5, '台北車站'], [15, '台中車站'], [25, '台南車站'], [35, '高雄車站']];
const UTILITIES = [[12, '電力公司'], [28, '自來水公司']];

function buildBoard() {
  const board = new Array(40);
  board[0] = { idx: 0, type: 'go', name: '起點', icon: '🏁' };
  board[2] = { idx: 2, type: 'community', name: '命運', icon: '🎴' };
  board[4] = { idx: 4, type: 'tax', name: '所得稅', icon: '🧾', amount: 200 };
  board[7] = { idx: 7, type: 'chance', name: '機會', icon: '❓' };
  board[10] = { idx: 10, type: 'jail', name: '監獄・探監', icon: '🔒' };
  board[17] = { idx: 17, type: 'community', name: '命運', icon: '🎴' };
  board[20] = { idx: 20, type: 'parking', name: '免費停車', icon: '🅿️' };
  board[22] = { idx: 22, type: 'chance', name: '機會', icon: '❓' };
  board[30] = { idx: 30, type: 'goToJail', name: '入獄', icon: '🚔' };
  board[33] = { idx: 33, type: 'community', name: '命運', icon: '🎴' };
  board[36] = { idx: 36, type: 'chance', name: '機會', icon: '❓' };
  board[38] = { idx: 38, type: 'tax', name: '奢侈稅', icon: '💎', amount: 100 };
  for (const [idx, name, group, price, rents, houseCost] of STREETS) {
    board[idx] = { idx, type: 'street', name, group, groupName: GROUPS[group].name,
      color: GROUPS[group].color, price, rents, houseCost, mortgage: price / 2, icon: '🏠' };
  }
  for (const [idx, name] of STATIONS) {
    board[idx] = { idx, type: 'station', name, price: 200, mortgage: 100, icon: '🚂',
      rents: [25, 50, 100, 200] };
  }
  for (const [idx, name] of UTILITIES) {
    board[idx] = { idx, type: 'utility', name, price: 150, mortgage: 75,
      icon: idx === 12 ? '💡' : '🚰' };
  }
  return board;
}
const BOARD = buildBoard();
const GROUP_SPACES = GROUPS.map((_, g) => BOARD.filter(s => s.type === 'street' && s.group === g).map(s => s.idx));
const isProperty = s => s && (s.type === 'street' || s.type === 'station' || s.type === 'utility');

// ---------- 機會 / 命運牌 (各 16 張, 原創文字) ----------
// type: money(+/-) | moveTo | nearestStation | nearestUtility | back3 | jail |
//       jailFree | repairs | collectEach | payEach
const CHANCE_CARDS = [
  { id: 'c1', type: 'moveTo', pos: 0, text: '環島旅行結束，回到起點！經過起點照領 $200。' },
  { id: 'c2', type: 'moveTo', pos: 39, text: '投資眼光精準，前進到信義商圈。' },
  { id: 'c3', type: 'moveTo', pos: 24, text: '搭船夜遊，前進到愛河河畔。' },
  { id: 'c4', type: 'moveTo', pos: 11, text: '肚子餓了，前進到逢甲夜市覓食。' },
  { id: 'c5', type: 'nearestStation', text: '趕火車！前進到最近的車站，若有人擁有，付雙倍租金。' },
  { id: 'c6', type: 'nearestStation', text: '朋友來接你，前進到最近的車站，若有人擁有，付雙倍租金。' },
  { id: 'c7', type: 'nearestUtility', text: '家裡跳電，前進到最近的公共事業公司；若有人擁有，擲骰付 10 倍點數租金。' },
  { id: 'c8', type: 'money', amount: 50, text: '股票配息入帳，銀行付你 $50。' },
  { id: 'c9', type: 'jailFree', text: '免獄卡：入獄時可使用這張卡免費出獄（保留備用）。' },
  { id: 'c10', type: 'back3', text: '走錯路了，後退 3 格。' },
  { id: 'c11', type: 'jail', text: '違規被抓，直接入獄！不經過起點、不領 $200。' },
  { id: 'c12', type: 'repairs', house: 25, hotel: 100, text: '房屋整修：每棟房子付 $25、每間旅館付 $100。' },
  { id: 'c13', type: 'money', amount: -15, text: '違規停車被開單，付罰款 $15。' },
  { id: 'c14', type: 'moveTo', pos: 5, text: '搭高鐵北上，前進到台北車站。' },
  { id: 'c15', type: 'payEach', amount: 50, text: '請客吃大餐，付給每位玩家 $50。' },
  { id: 'c16', type: 'money', amount: 150, text: '借出的錢連本帶利還回來了，銀行付你 $150。' },
];
const COMMUNITY_CARDS = [
  { id: 'm1', type: 'moveTo', pos: 0, text: '社區旅遊出發，回到起點！經過起點照領 $200。' },
  { id: 'm2', type: 'money', amount: 200, text: '銀行結算錯誤對你有利，銀行付你 $200。' },
  { id: 'm3', type: 'money', amount: -50, text: '身體不舒服去看診，付醫藥費 $50。' },
  { id: 'm4', type: 'money', amount: 50, text: '賣掉二手家具，銀行付你 $50。' },
  { id: 'm5', type: 'jailFree', text: '免獄卡：入獄時可使用這張卡免費出獄（保留備用）。' },
  { id: 'm6', type: 'jail', text: '社區糾紛鬧上警局，直接入獄！不經過起點、不領 $200。' },
  { id: 'm7', type: 'collectEach', amount: 10, text: '今天你生日！每位玩家付你 $10 祝福金。' },
  { id: 'm8', type: 'money', amount: 100, text: '年終獎金入帳，銀行付你 $100。' },
  { id: 'm9', type: 'money', amount: 20, text: '退稅通知，銀行付你 $20。' },
  { id: 'm10', type: 'money', amount: -100, text: '住院休養，付醫療費 $100。' },
  { id: 'm11', type: 'money', amount: -50, text: '繳學費，付 $50。' },
  { id: 'm12', type: 'money', amount: 25, text: '幫鄰居諮詢收費，銀行付你 $25。' },
  { id: 'm13', type: 'repairs', house: 40, hotel: 115, text: '街道維修分攤：每棟房子付 $40、每間旅館付 $115。' },
  { id: 'm14', type: 'money', amount: 10, text: '歌唱比賽得第二名，獎金 $10。' },
  { id: 'm15', type: 'money', amount: 100, text: '繼承一筆祖產，銀行付你 $100。' },
  { id: 'm16', type: 'payEach', amount: 25, text: '社區活動你當主辦，付給每位玩家 $25 車馬費。' },
];
const CARD_BY_ID = {};
for (const c of CHANCE_CARDS) CARD_BY_ID[c.id] = { ...c, deck: 'chance' };
for (const c of COMMUNITY_CARDS) CARD_BY_ID[c.id] = { ...c, deck: 'community' };

// ---------- 常數 ----------
const START_CASH = 1500;
const GO_SALARY = 200;
const JAIL_FINE = 50;
const MAX_ROUNDS = 60;
const PLAYER_COLORS = ['#e63946', '#1d6fb8', '#2a9d5c', '#f2a705'];
const AI_NAMES = ['AI 大亨', 'AI 地主婆', 'AI 包租公', 'AI 炒房俠'];
const MAX_ROOMS = 200;

class GameError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function randHex(n) { return crypto.randomBytes(n).toString('hex'); }

// ---------- 房間 ----------
const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randCode() {
  let c = '';
  for (let i = 0; i < 5; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return c;
}
function evictRooms() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > 2 * 60 * 60 * 1000) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      rooms.delete(code);
    }
  }
}
function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 100) room.log.splice(0, room.log.length - 100);
}
function newPlayer(name, isAI) {
  return { id: randHex(6), name, token: isAI ? null : randHex(16), isAI: !!isAI,
    cash: START_CASH, position: 0, inJail: false, jailTurns: 0, jailCardDecks: [],
    bankrupt: false, lastSeen: Date.now(), lastTradeProposalRound: -99 };
}
function newRoom(hostName) {
  evictRooms();
  if (rooms.size >= MAX_ROOMS) return null;
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host], phase: 'lobby', // lobby|playing|finished
    boardState: BOARD.map(() => ({ owner: -1, houses: 0, mortgaged: false })),
    decks: { chance: [], community: [] }, discards: { chance: [], community: [] },
    currentIdx: 0, turnPhase: 'preRoll', // preRoll|buy|postRoll|jailChoice|debt|trade
    prevTurnPhase: null, dice: null, doublesCount: 0, currentDoubles: false,
    pending: null, // {type:'buy',playerIdx,spaceIdx} | {type:'debt',playerIdx,amount,creditorIdx,reason,resume}
    pendingTrade: null, payQueue: [], round: 1, winnerIdx: -1, winnerCounted: false,
    wins: {}, lastCard: null, cardSeq: 0, log: [], aiTimer: null, aiDelay: null,
    aiTradeTried: false, forcedDice: [], createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, hostName + ' 建立了房間');
  return { room, player: host };
}

// ---------- 查詢 / 計算 ----------
const solventPlayers = room => room.players.map((p, i) => i).filter(i => !room.players[i].bankrupt);
function ownedSpaces(room, playerIdx) {
  const out = [];
  room.boardState.forEach((st, idx) => { if (st.owner === playerIdx) out.push(idx); });
  return out;
}
function ownsFullSet(boardState, playerIdx, group) {
  return GROUP_SPACES[group].every(idx => boardState[idx].owner === playerIdx);
}
// boardState: [{owner,houses,mortgaged}] houses 5 = 旅館
function calcRent(boardState, spaceIdx, diceTotal = 0, opts = {}) {
  const space = BOARD[spaceIdx];
  const st = boardState[spaceIdx];
  if (!isProperty(space) || !st || st.owner < 0 || st.mortgaged) return 0;
  if (space.type === 'street') {
    if (st.houses > 0) return space.rents[st.houses];
    let rent = space.rents[0];
    const setMortgaged = GROUP_SPACES[space.group].some(idx => boardState[idx].mortgaged);
    if (ownsFullSet(boardState, st.owner, space.group) && !setMortgaged) rent *= 2;
    return rent;
  }
  if (space.type === 'station') {
    const count = STATIONS.filter(([idx]) => boardState[idx].owner === st.owner).length;
    return space.rents[count - 1] * (opts.stationMultiplier || 1);
  }
  // utility
  const count = UTILITIES.filter(([idx]) => boardState[idx].owner === st.owner).length;
  const mult = opts.utilityMultiplier || (count >= 2 ? 10 : 4);
  return (diceTotal || 0) * mult;
}
function netWorth(room, playerIdx) {
  const p = room.players[playerIdx];
  if (p.bankrupt) return 0;
  let total = p.cash;
  for (const idx of ownedSpaces(room, playerIdx)) {
    const space = BOARD[idx];
    const st = room.boardState[idx];
    total += st.mortgaged ? space.mortgage : space.price;
    if (space.type === 'street') total += st.houses * space.houseCost; // 旅館=5 單位成本
  }
  return total;
}
// 可變現總額: 現金 + 賣建築 (半價) + 未抵押地產抵押值
function raisable(room, playerIdx) {
  let total = room.players[playerIdx].cash;
  for (const idx of ownedSpaces(room, playerIdx)) {
    const space = BOARD[idx];
    const st = room.boardState[idx];
    if (space.type === 'street') total += st.houses * (space.houseCost / 2);
    if (!st.mortgaged) total += space.mortgage;
  }
  return total;
}
function rollDice(room) {
  if (room.forcedDice.length) return room.forcedDice.shift();
  return [crypto.randomInt(1, 7), crypto.randomInt(1, 7)];
}

// ---------- 遊戲流程 ----------
function startGame(room) {
  room.boardState = BOARD.map(() => ({ owner: -1, houses: 0, mortgaged: false }));
  room.decks = {
    chance: shuffle(CHANCE_CARDS.map(c => c.id)),
    community: shuffle(COMMUNITY_CARDS.map(c => c.id)),
  };
  room.discards = { chance: [], community: [] };
  room.players.forEach(p => {
    p.cash = START_CASH; p.position = 0; p.inJail = false; p.jailTurns = 0;
    p.jailCardDecks = []; p.bankrupt = false; p.lastTradeProposalRound = -99;
  });
  room.currentIdx = 0; room.round = 1; room.dice = null;
  room.pending = null; room.pendingTrade = null; room.payQueue = [];
  room.winnerIdx = -1; room.winnerCounted = false; room.lastCard = null;
  room.phase = 'playing';
  log(room, '🎲 遊戲開始！每人起始資金 $' + START_CASH + '，由 ' + room.players[0].name + ' 先擲骰');
  beginTurn(room);
}
function rematch(room) {
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  room.phase = 'lobby';
  room.boardState = BOARD.map(() => ({ owner: -1, houses: 0, mortgaged: false }));
  room.pending = null; room.pendingTrade = null; room.payQueue = [];
  room.winnerIdx = -1; room.round = 1; room.dice = null; room.lastCard = null;
  room.players.forEach(p => {
    p.cash = START_CASH; p.position = 0; p.inJail = false; p.jailTurns = 0;
    p.jailCardDecks = []; p.bankrupt = false;
  });
  log(room, '房主重開了遊戲，回到大廳（累計勝場保留）');
}
function beginTurn(room) {
  const p = room.players[room.currentIdx];
  room.doublesCount = 0;
  room.currentDoubles = false;
  room.aiTradeTried = false;
  room.turnPhase = p.inJail ? 'jailChoice' : 'preRoll';
  scheduleAI(room);
}
function finishGame(room, winnerIdx, reason) {
  room.phase = 'finished';
  room.winnerIdx = winnerIdx;
  room.pending = null; room.pendingTrade = null; room.payQueue = [];
  if (!room.winnerCounted && winnerIdx >= 0) {
    const id = room.players[winnerIdx].id;
    room.wins[id] = (room.wins[id] || 0) + 1;
    room.winnerCounted = true;
  }
  log(room, '🏆 ' + reason + '冠軍是 ' + room.players[winnerIdx].name +
    '（淨資產 $' + netWorth(room, winnerIdx) + '）！');
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
}
function checkLastSolvent(room) {
  const alive = solventPlayers(room);
  if (room.phase === 'playing' && alive.length === 1) {
    finishGame(room, alive[0], '其他玩家都破產了，');
    return true;
  }
  return false;
}
function advanceTurn(room) {
  if (room.phase !== 'playing') return;
  if (checkLastSolvent(room)) return;
  const prev = room.currentIdx;
  let next = prev;
  do { next = (next + 1) % room.players.length; } while (room.players[next].bankrupt);
  if (next <= prev) {
    room.round++;
    if (room.round > MAX_ROUNDS) {
      room.round = MAX_ROUNDS;
      const alive = solventPlayers(room);
      alive.sort((a, b) => netWorth(room, b) - netWorth(room, a) ||
        room.players[b].cash - room.players[a].cash);
      finishGame(room, alive[0], '已達 ' + MAX_ROUNDS + ' 回合上限，以淨資產決勝，');
      return;
    }
    log(room, '— 第 ' + room.round + ' 回合 —');
  }
  room.currentIdx = next;
  room.pending = null; room.pendingTrade = null;
  beginTurn(room);
}
// 落地結算完成後: 雙骰再擲 / 等待結束回合
function finishResolve(room) {
  if (room.phase !== 'playing') return;
  if (room.pending || room.pendingTrade) return;
  const p = room.players[room.currentIdx];
  if (p.bankrupt) { advanceTurn(room); return; }
  if (room.currentDoubles && !p.inJail) {
    room.currentDoubles = false;
    room.turnPhase = 'preRoll';
    log(room, p.name + ' 擲出雙骰，可以再擲一次！');
  } else {
    room.currentDoubles = false;
    room.turnPhase = 'postRoll';
  }
  scheduleAI(room);
}
function sendToJail(room, playerIdx) {
  const p = room.players[playerIdx];
  p.position = 10; p.inJail = true; p.jailTurns = 0;
  room.currentDoubles = false;
  log(room, '🚔 ' + p.name + ' 入獄了！');
}
function movePlayer(room, playerIdx, steps, collectGo = true) {
  const p = room.players[playerIdx];
  const from = p.position;
  let to = from + steps;
  if (to >= 40) {
    to -= 40;
    if (collectGo) { p.cash += GO_SALARY; log(room, p.name + ' 經過起點，領 $' + GO_SALARY); }
  }
  p.position = to;
  return to;
}
function moveToSpace(room, playerIdx, target, collectGo = true) {
  const p = room.players[playerIdx];
  if (collectGo && target < p.position) {
    p.cash += GO_SALARY;
    log(room, p.name + ' 經過起點，領 $' + GO_SALARY);
  } else if (collectGo && target === 0 && p.position !== 0) {
    p.cash += GO_SALARY;
    log(room, p.name + ' 回到起點，領 $' + GO_SALARY);
  }
  p.position = target;
}

// ---------- 付款 / 債務 / 破產 ----------
// creditorIdx = -1 表示銀行。resume: {kind:'finishResolve'|'jailPaid'|'jailMove'|'queue'|'none', steps}
function charge(room, payerIdx, amount, creditorIdx, reason, resume) {
  if (amount <= 0) { resumeAfterPayment(room, resume); return 'paid'; }
  const payer = room.players[payerIdx];
  if (payer.cash >= amount) {
    payer.cash -= amount;
    if (creditorIdx >= 0) room.players[creditorIdx].cash += amount;
    log(room, payer.name + ' ' + reason + '，付 $' + amount +
      (creditorIdx >= 0 ? ' 給 ' + room.players[creditorIdx].name : ' 給銀行'));
    resumeAfterPayment(room, resume);
    return 'paid';
  }
  room.pending = { type: 'debt', playerIdx: payerIdx, amount, creditorIdx, reason, resume };
  room.turnPhase = 'debt';
  log(room, '⚠️ ' + payer.name + ' 現金不足（$' + payer.cash + '），需付 $' + amount +
    '（' + reason + '），請賣建築或抵押地產籌錢，或宣告破產');
  scheduleAI(room);
  return 'debt';
}
function resumeAfterPayment(room, resume) {
  if (room.phase !== 'playing' || !resume) return;
  if (resume.kind === 'queue') { processPayQueue(room); return; }
  if (resume.kind === 'jailPaid') {
    const p = room.players[room.currentIdx];
    p.inJail = false; p.jailTurns = 0;
    room.turnPhase = 'preRoll';
    log(room, p.name + ' 出獄了，請擲骰');
    scheduleAI(room);
    return;
  }
  if (resume.kind === 'jailMove') {
    const p = room.players[room.currentIdx];
    p.inJail = false; p.jailTurns = 0;
    room.currentDoubles = false;
    movePlayer(room, room.currentIdx, resume.steps);
    log(room, p.name + ' 繳清保釋金出獄，前進 ' + resume.steps + ' 格到「' + BOARD[p.position].name + '」');
    resolveLanding(room, room.currentIdx, resume.steps, {});
    return;
  }
  if (resume.kind === 'finishResolve') { finishResolve(room); return; }
}
function processPayQueue(room) {
  if (room.phase !== 'playing') return;
  const next = room.payQueue.shift();
  if (!next) { finishResolve(room); return; }
  if (room.players[next.payerIdx].bankrupt) { processPayQueue(room); return; }
  charge(room, next.payerIdx, next.amount, next.creditorIdx, next.reason, { kind: 'queue' });
}
function declareBankruptcy(room, payerIdx) {
  const pending = room.pending;
  const creditorIdx = pending && pending.type === 'debt' ? pending.creditorIdx : -1;
  const payer = room.players[payerIdx];
  const props = ownedSpaces(room, payerIdx);
  if (creditorIdx >= 0 && !room.players[creditorIdx].bankrupt) {
    const creditor = room.players[creditorIdx];
    creditor.cash += payer.cash;
    for (const idx of props) room.boardState[idx].owner = creditorIdx; // 抵押/建築保留
    creditor.jailCardDecks.push(...payer.jailCardDecks);
    log(room, '💸 ' + payer.name + ' 破產！現金、地產與免獄卡全數轉給 ' + creditor.name);
  } else {
    for (const idx of props) {
      room.boardState[idx] = { owner: -1, houses: 0, mortgaged: false };
    }
    for (const deck of payer.jailCardDecks) room.discards[deck].push(deck === 'chance' ? 'c9' : 'm5');
    log(room, '💸 ' + payer.name + ' 破產！地產全數歸還銀行');
  }
  payer.cash = 0; payer.bankrupt = true; payer.inJail = false; payer.jailCardDecks = [];
  room.pending = null;
  if (checkLastSolvent(room)) return;
  if (payerIdx === room.currentIdx) {
    room.payQueue = [];
    advanceTurn(room);
  } else if (room.payQueue.length) {
    room.turnPhase = 'postRoll';
    processPayQueue(room);
  } else {
    finishResolve(room);
  }
}

// ---------- 落地結算 ----------
function resolveLanding(room, playerIdx, diceTotal, opts) {
  const p = room.players[playerIdx];
  const space = BOARD[p.position];
  const st = room.boardState[p.position];
  if (isProperty(space)) {
    if (st.owner === -1) {
      room.pending = { type: 'buy', playerIdx, spaceIdx: p.position };
      room.turnPhase = 'buy';
      log(room, p.name + ' 停在「' + space.name + '」（$' + space.price + '），決定是否買下');
      scheduleAI(room);
      return;
    }
    if (st.owner === playerIdx) {
      log(room, p.name + ' 停在自己的「' + space.name + '」');
      finishResolve(room);
      return;
    }
    if (st.mortgaged) {
      log(room, '「' + space.name + '」已抵押，' + p.name + ' 不用付租金');
      finishResolve(room);
      return;
    }
    let rentDice = diceTotal;
    if (space.type === 'utility' && opts.utilityRollDice) {
      const d = rollDice(room);
      room.dice = d;
      rentDice = d[0] + d[1];
      log(room, p.name + ' 為公共事業租金擲骰：' + d[0] + '+' + d[1] + '=' + rentDice);
    }
    const rent = calcRent(room.boardState, p.position, rentDice, opts);
    charge(room, playerIdx, rent, st.owner,
      '停在 ' + room.players[st.owner].name + ' 的「' + space.name + '」付租金',
      { kind: 'finishResolve' });
    return;
  }
  switch (space.type) {
    case 'go': log(room, p.name + ' 停在起點'); finishResolve(room); return;
    case 'parking': log(room, p.name + ' 在免費停車休息'); finishResolve(room); return;
    case 'jail': log(room, p.name + ' 到監獄探監'); finishResolve(room); return;
    case 'goToJail': sendToJail(room, playerIdx); finishResolve(room); return;
    case 'tax':
      charge(room, playerIdx, space.amount, -1, '繳' + space.name, { kind: 'finishResolve' });
      return;
    case 'chance': drawCard(room, playerIdx, 'chance'); return;
    case 'community': drawCard(room, playerIdx, 'community'); return;
    default: finishResolve(room);
  }
}
function drawCard(room, playerIdx, deckName) {
  if (!room.decks[deckName].length) {
    room.decks[deckName] = shuffle(room.discards[deckName].splice(0));
    log(room, (deckName === 'chance' ? '機會' : '命運') + '牌堆洗牌重來');
  }
  const id = room.decks[deckName].pop();
  const card = CARD_BY_ID[id];
  const p = room.players[playerIdx];
  room.lastCard = { seq: ++room.cardSeq, deck: deckName, text: card.text, playerName: p.name };
  log(room, (deckName === 'chance' ? '❓ 機會' : '🎴 命運') + '：' + p.name + ' 抽到「' + card.text + '」');
  if (card.type !== 'jailFree') room.discards[deckName].push(id);
  applyCard(room, playerIdx, card);
}
function applyCard(room, playerIdx, card) {
  const p = room.players[playerIdx];
  switch (card.type) {
    case 'money':
      if (card.amount >= 0) { p.cash += card.amount; finishResolve(room); }
      else charge(room, playerIdx, -card.amount, -1, '依牌面付款', { kind: 'finishResolve' });
      return;
    case 'jailFree':
      p.jailCardDecks.push(card.deck);
      finishResolve(room);
      return;
    case 'jail':
      sendToJail(room, playerIdx);
      finishResolve(room);
      return;
    case 'back3': {
      p.position = (p.position + 37) % 40;
      log(room, p.name + ' 後退到「' + BOARD[p.position].name + '」');
      resolveLanding(room, playerIdx, 0, { utilityRollDice: true });
      return;
    }
    case 'moveTo':
      moveToSpace(room, playerIdx, card.pos, true);
      log(room, p.name + ' 前進到「' + BOARD[card.pos].name + '」');
      resolveLanding(room, playerIdx, 0, { utilityRollDice: true });
      return;
    case 'nearestStation': {
      let target = STATIONS.map(([i]) => i).find(i => i > p.position);
      if (target === undefined) target = STATIONS[0][0];
      moveToSpace(room, playerIdx, target, true);
      log(room, p.name + ' 前進到最近的車站「' + BOARD[target].name + '」');
      resolveLanding(room, playerIdx, 0, { stationMultiplier: 2 });
      return;
    }
    case 'nearestUtility': {
      let target = UTILITIES.map(([i]) => i).find(i => i > p.position);
      if (target === undefined) target = UTILITIES[0][0];
      moveToSpace(room, playerIdx, target, true);
      log(room, p.name + ' 前進到「' + BOARD[target].name + '」');
      resolveLanding(room, playerIdx, 0, { utilityMultiplier: 10, utilityRollDice: true });
      return;
    }
    case 'repairs': {
      let houses = 0, hotels = 0;
      for (const idx of ownedSpaces(room, playerIdx)) {
        const h = room.boardState[idx].houses;
        if (h === 5) hotels++; else houses += h;
      }
      const total = houses * card.house + hotels * card.hotel;
      if (total === 0) { log(room, p.name + ' 沒有建築，不用付維修費'); finishResolve(room); }
      else charge(room, playerIdx, total, -1,
        '付維修費（房子 ' + houses + ' 棟、旅館 ' + hotels + ' 間）', { kind: 'finishResolve' });
      return;
    }
    case 'collectEach': {
      room.payQueue = solventPlayers(room).filter(i => i !== playerIdx)
        .map(i => ({ payerIdx: i, amount: card.amount, creditorIdx: playerIdx, reason: '付祝福金' }));
      processPayQueue(room);
      return;
    }
    case 'payEach': {
      room.payQueue = solventPlayers(room).filter(i => i !== playerIdx)
        .map(i => ({ payerIdx: playerIdx, amount: card.amount, creditorIdx: i, reason: '依牌面付給大家' }));
      processPayQueue(room);
      return;
    }
    default: finishResolve(room);
  }
}

// ---------- 玩家動作 (伺服器驗證) ----------
function playerIndex(room, player) { return room.players.findIndex(p => p.id === player.id); }
function requirePlaying(room) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
}
function requireCurrent(room, player) {
  requirePlaying(room);
  if (room.players[room.currentIdx].id !== player.id) throw new GameError('還沒輪到你', 403);
}
// 可管理資產: 自己回合 (擲骰前/後/監獄抉擇/買地抉擇) 或債務籌錢中
function canManage(room, idx) {
  if (room.phase !== 'playing') return false;
  if (room.pending && room.pending.type === 'debt' && room.pending.playerIdx === idx) return true;
  return idx === room.currentIdx &&
    ['preRoll', 'postRoll', 'jailChoice', 'buy'].includes(room.turnPhase);
}
function canBuildPhase(room, idx) {
  return room.phase === 'playing' && idx === room.currentIdx &&
    ['preRoll', 'postRoll', 'jailChoice'].includes(room.turnPhase);
}

function doRoll(room, player) {
  requireCurrent(room, player);
  if (room.turnPhase !== 'preRoll') throw new GameError('現在不能擲骰');
  const idx = room.currentIdx;
  const dice = rollDice(room);
  room.dice = dice;
  const sum = dice[0] + dice[1];
  const doubles = dice[0] === dice[1];
  log(room, player.name + ' 擲出 ' + dice[0] + '+' + dice[1] + '=' + sum + (doubles ? '（雙骰！）' : ''));
  if (doubles) {
    room.doublesCount++;
    if (room.doublesCount >= 3) {
      log(room, player.name + ' 連續三次雙骰，超速入獄！');
      sendToJail(room, idx);
      advanceTurn(room);
      return;
    }
  }
  room.currentDoubles = doubles;
  movePlayer(room, idx, sum);
  log(room, player.name + ' 前進到「' + BOARD[player.position].name + '」');
  resolveLanding(room, idx, sum, {});
}
function doBuy(room, player, buy) {
  requirePlaying(room);
  const pending = room.pending;
  if (!pending || pending.type !== 'buy') throw new GameError('目前沒有買地抉擇');
  if (room.players[pending.playerIdx].id !== player.id) throw new GameError('不是你的買地抉擇', 403);
  const space = BOARD[pending.spaceIdx];
  room.pending = null;
  if (buy) {
    if (player.cash < space.price) {
      room.pending = pending;
      throw new GameError('現金不足，無法買下（可先抵押其他地產籌錢）');
    }
    player.cash -= space.price;
    room.boardState[pending.spaceIdx].owner = pending.playerIdx;
    log(room, '🏠 ' + player.name + ' 以 $' + space.price + ' 買下「' + space.name + '」');
  } else {
    log(room, player.name + ' 放棄購買「' + space.name + '」（本遊戲不拍賣）');
  }
  finishResolve(room);
}
function doEndTurn(room, player) {
  requireCurrent(room, player);
  if (room.turnPhase !== 'postRoll') throw new GameError('還不能結束回合（先擲骰/完成結算）');
  log(room, player.name + ' 結束回合');
  advanceTurn(room);
}
function doPayJail(room, player) {
  requireCurrent(room, player);
  if (room.turnPhase !== 'jailChoice' || !player.inJail) throw new GameError('你不在監獄抉擇階段');
  charge(room, room.currentIdx, JAIL_FINE, -1, '繳保釋金', { kind: 'jailPaid' });
}
function doUseJailCard(room, player) {
  requireCurrent(room, player);
  if (room.turnPhase !== 'jailChoice' || !player.inJail) throw new GameError('你不在監獄抉擇階段');
  if (!player.jailCardDecks.length) throw new GameError('你沒有免獄卡');
  const deck = player.jailCardDecks.shift();
  room.discards[deck].push(deck === 'chance' ? 'c9' : 'm5');
  player.inJail = false; player.jailTurns = 0;
  room.turnPhase = 'preRoll';
  log(room, player.name + ' 使用免獄卡出獄，請擲骰');
  scheduleAI(room);
}
function doRollJail(room, player) {
  requireCurrent(room, player);
  if (room.turnPhase !== 'jailChoice' || !player.inJail) throw new GameError('你不在監獄抉擇階段');
  const dice = rollDice(room);
  room.dice = dice;
  const sum = dice[0] + dice[1];
  if (dice[0] === dice[1]) {
    player.inJail = false; player.jailTurns = 0;
    room.currentDoubles = false; // 監獄雙骰不額外再擲
    movePlayer(room, room.currentIdx, sum);
    log(room, player.name + ' 擲出雙骰 ' + dice[0] + '+' + dice[1] + '，出獄前進到「' +
      BOARD[player.position].name + '」');
    resolveLanding(room, room.currentIdx, sum, {});
    return;
  }
  player.jailTurns++;
  log(room, player.name + ' 試擲雙骰失敗（' + dice[0] + '+' + dice[1] + '），已失敗 ' +
    player.jailTurns + ' 次');
  if (player.jailTurns >= 3) {
    log(room, player.name + ' 三次失敗，必須繳 $' + JAIL_FINE + ' 保釋金並依點數前進');
    charge(room, room.currentIdx, JAIL_FINE, -1, '繳保釋金', { kind: 'jailMove', steps: sum });
  } else {
    room.turnPhase = 'postRoll';
    scheduleAI(room);
  }
}
function validSpaceIdx(v) {
  if (!Number.isInteger(v) || v < 0 || v > 39) throw new GameError('地產編號不正確');
  return v;
}
function doBuild(room, player, spaceIdx) {
  requirePlaying(room);
  const idx = playerIndex(room, player);
  if (!canBuildPhase(room, idx)) throw new GameError('只能在自己回合擲骰前/後蓋房');
  const space = BOARD[validSpaceIdx(spaceIdx)];
  const st = room.boardState[spaceIdx];
  if (space.type !== 'street') throw new GameError('只有街道地產可以蓋房');
  if (st.owner !== idx) throw new GameError('這不是你的地產', 403);
  if (!ownsFullSet(room.boardState, idx, space.group)) throw new GameError('要集滿同色地產才能蓋房');
  if (GROUP_SPACES[space.group].some(i => room.boardState[i].mortgaged)) {
    throw new GameError('同色地產有抵押中，不能蓋房');
  }
  if (st.houses >= 5) throw new GameError('已經是旅館了');
  const minHouses = Math.min(...GROUP_SPACES[space.group].map(i => room.boardState[i].houses));
  if (st.houses !== minHouses) throw new GameError('蓋房要平均分配：先在房子較少的地產蓋');
  if (player.cash < space.houseCost) throw new GameError('現金不足，蓋房需要 $' + space.houseCost);
  player.cash -= space.houseCost;
  st.houses++;
  log(room, '🔨 ' + player.name + ' 在「' + space.name + '」' +
    (st.houses === 5 ? '蓋了旅館！' : '蓋了第 ' + st.houses + ' 棟房子') + '（$' + space.houseCost + '）');
  scheduleAI(room);
}
function doSellBuilding(room, player, spaceIdx) {
  requirePlaying(room);
  const idx = playerIndex(room, player);
  if (!canManage(room, idx)) throw new GameError('現在不能賣建築');
  const space = BOARD[validSpaceIdx(spaceIdx)];
  const st = room.boardState[spaceIdx];
  if (space.type !== 'street' || st.owner !== idx) throw new GameError('這不是你的街道地產', 403);
  if (st.houses <= 0) throw new GameError('這裡沒有建築可賣');
  const maxHouses = Math.max(...GROUP_SPACES[space.group].map(i => room.boardState[i].houses));
  if (st.houses !== maxHouses) throw new GameError('賣房要平均：先賣房子較多的地產');
  st.houses--;
  const gain = space.houseCost / 2;
  player.cash += gain;
  log(room, player.name + ' 賣掉「' + space.name + '」一棟建築，回收 $' + gain);
  scheduleAI(room);
}
function doMortgage(room, player, spaceIdx) {
  requirePlaying(room);
  const idx = playerIndex(room, player);
  if (!canManage(room, idx)) throw new GameError('現在不能抵押');
  const space = BOARD[validSpaceIdx(spaceIdx)];
  const st = room.boardState[spaceIdx];
  if (!isProperty(space) || st.owner !== idx) throw new GameError('這不是你的地產', 403);
  if (st.mortgaged) throw new GameError('已經抵押了');
  if (space.type === 'street' &&
      GROUP_SPACES[space.group].some(i => room.boardState[i].houses > 0)) {
    throw new GameError('同色地產上有建築，要先賣掉建築才能抵押');
  }
  st.mortgaged = true;
  player.cash += space.mortgage;
  log(room, player.name + ' 抵押「' + space.name + '」，取得 $' + space.mortgage);
  scheduleAI(room);
}
function doUnmortgage(room, player, spaceIdx) {
  requirePlaying(room);
  const idx = playerIndex(room, player);
  if (!canBuildPhase(room, idx)) throw new GameError('只能在自己回合贖回抵押');
  const space = BOARD[validSpaceIdx(spaceIdx)];
  const st = room.boardState[spaceIdx];
  if (!isProperty(space) || st.owner !== idx) throw new GameError('這不是你的地產', 403);
  if (!st.mortgaged) throw new GameError('這塊地產沒有抵押');
  const cost = Math.ceil(space.mortgage * 11 / 10);
  if (player.cash < cost) throw new GameError('現金不足，贖回需要 $' + cost + '（含 10% 利息）');
  player.cash -= cost;
  st.mortgaged = false;
  log(room, player.name + ' 以 $' + cost + ' 贖回「' + space.name + '」');
  scheduleAI(room);
}
// ---------- 交易 ----------
function validateTradeSide(room, ownerIdx, props, cash, label) {
  if (!Number.isInteger(cash) || cash < 0) throw new GameError(label + '現金金額不正確');
  if (cash > room.players[ownerIdx].cash) throw new GameError(label + '現金不足');
  if (!Array.isArray(props)) throw new GameError(label + '地產清單不正確');
  const seen = new Set();
  for (const idx of props) {
    validSpaceIdx(idx);
    if (seen.has(idx)) throw new GameError('地產清單有重複');
    seen.add(idx);
    const space = BOARD[idx];
    if (!isProperty(space)) throw new GameError('「' + space.name + '」不能交易');
    if (room.boardState[idx].owner !== ownerIdx) {
      throw new GameError('「' + space.name + '」不屬於' + room.players[ownerIdx].name);
    }
    if (space.type === 'street' &&
        GROUP_SPACES[space.group].some(i => room.boardState[i].houses > 0)) {
      throw new GameError('「' + space.name + '」同色地產上有建築，要先賣掉才能交易');
    }
  }
}
function doProposeTrade(room, player, body) {
  requireCurrent(room, player);
  if (!['preRoll', 'postRoll', 'jailChoice'].includes(room.turnPhase)) {
    throw new GameError('現在不能提出交易');
  }
  if (room.pendingTrade) throw new GameError('已有一筆交易進行中');
  const fromIdx = room.currentIdx;
  let toIdx = body.targetIdx;
  if (!Number.isInteger(toIdx) && body.targetId) {
    toIdx = room.players.findIndex(p => p.id === body.targetId);
  }
  if (!Number.isInteger(toIdx) || toIdx < 0 || toIdx >= room.players.length || toIdx === fromIdx) {
    throw new GameError('交易對象不正確');
  }
  if (room.players[toIdx].bankrupt) throw new GameError('對方已破產，不能交易');
  const offerCash = body.offerCash || 0;
  const requestCash = body.requestCash || 0;
  const offerProps = body.offerProps || [];
  const requestProps = body.requestProps || [];
  validateTradeSide(room, fromIdx, offerProps, offerCash, '你提供的');
  validateTradeSide(room, toIdx, requestProps, requestCash, '對方需提供的');
  if (!offerCash && !requestCash && !offerProps.length && !requestProps.length) {
    throw new GameError('交易內容不能全部是空的');
  }
  room.pendingTrade = { fromIdx, toIdx, offerCash, requestCash, offerProps, requestProps };
  room.prevTurnPhase = room.turnPhase;
  room.turnPhase = 'trade';
  const names = list => list.map(i => '「' + BOARD[i].name + '」').join('、') || '無';
  log(room, '🤝 ' + player.name + ' 向 ' + room.players[toIdx].name + ' 提出交易：出 $' +
    offerCash + '＋' + names(offerProps) + '，換 $' + requestCash + '＋' + names(requestProps));
  scheduleAI(room);
}
function resolveTrade(room, accept) {
  const t = room.pendingTrade;
  if (!t) throw new GameError('目前沒有進行中的交易');
  room.pendingTrade = null;
  room.turnPhase = room.prevTurnPhase || 'preRoll';
  room.prevTurnPhase = null;
  if (!accept) {
    log(room, room.players[t.toIdx].name + ' 拒絕了交易');
    scheduleAI(room);
    return;
  }
  // 重新驗證 (期間狀態可能改變)
  validateTradeSide(room, t.fromIdx, t.offerProps, t.offerCash, '提案者提供的');
  validateTradeSide(room, t.toIdx, t.requestProps, t.requestCash, '對方需提供的');
  const from = room.players[t.fromIdx];
  const to = room.players[t.toIdx];
  from.cash += t.requestCash - t.offerCash;
  to.cash += t.offerCash - t.requestCash;
  for (const idx of t.offerProps) room.boardState[idx].owner = t.toIdx;
  for (const idx of t.requestProps) room.boardState[idx].owner = t.fromIdx;
  log(room, '✅ 交易成立！' + from.name + ' 與 ' + to.name + ' 完成交換');
  scheduleAI(room);
}
function doRespondTrade(room, player, accept) {
  requirePlaying(room);
  if (!room.pendingTrade) throw new GameError('目前沒有進行中的交易');
  if (room.players[room.pendingTrade.toIdx].id !== player.id) {
    throw new GameError('這筆交易不是給你的', 403);
  }
  resolveTrade(room, !!accept);
}
function doCancelTrade(room, player) {
  requirePlaying(room);
  if (!room.pendingTrade) throw new GameError('目前沒有進行中的交易');
  if (room.players[room.pendingTrade.fromIdx].id !== player.id) {
    throw new GameError('只有提案者可以取消交易', 403);
  }
  const t = room.pendingTrade;
  room.pendingTrade = null;
  room.turnPhase = room.prevTurnPhase || 'preRoll';
  room.prevTurnPhase = null;
  log(room, player.name + ' 取消了交易提案');
  scheduleAI(room);
}
function doPayDebt(room, player) {
  requirePlaying(room);
  const pending = room.pending;
  if (!pending || pending.type !== 'debt') throw new GameError('目前沒有債務');
  if (room.players[pending.playerIdx].id !== player.id) throw new GameError('這不是你的債務', 403);
  if (player.cash < pending.amount) throw new GameError('現金仍不足，請先賣建築或抵押地產');
  room.pending = null;
  player.cash -= pending.amount;
  if (pending.creditorIdx >= 0) room.players[pending.creditorIdx].cash += pending.amount;
  log(room, player.name + ' 籌到錢，繳清 $' + pending.amount +
    (pending.creditorIdx >= 0 ? ' 給 ' + room.players[pending.creditorIdx].name : ' 給銀行'));
  resumeAfterPayment(room, pending.resume);
}
function doBankrupt(room, player) {
  requirePlaying(room);
  const pending = room.pending;
  const idx = playerIndex(room, player);
  const inDebt = pending && pending.type === 'debt' && pending.playerIdx === idx;
  const jailBroke = room.turnPhase === 'jailChoice' && idx === room.currentIdx &&
    raisable(room, idx) < JAIL_FINE;
  if (!inDebt && !jailBroke) throw new GameError('目前不能宣告破產（僅限債務籌不出錢時）');
  declareBankruptcy(room, idx);
}

// ---------- AI ----------
function aiDelayMs(room) {
  if (room.aiDelay != null) return room.aiDelay;
  const env = Number(process.env.MONOPOLY_AI_DELAY);
  return Number.isFinite(env) && env >= 0 && process.env.MONOPOLY_AI_DELAY ? env : 850;
}
function aiActorIdx(room) {
  if (room.phase !== 'playing') return -1;
  if (room.pendingTrade) {
    const i = room.pendingTrade.toIdx;
    return room.players[i].isAI ? i : -1;
  }
  if (room.pending) {
    const i = room.pending.playerIdx;
    return room.players[i].isAI ? i : -1;
  }
  const i = room.currentIdx;
  return room.players[i].isAI && !room.players[i].bankrupt ? i : -1;
}
function scheduleAI(room) {
  if (room.aiTimer || room.phase !== 'playing') return;
  if (aiActorIdx(room) < 0) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiStep(room); } catch (e) { console.error('AI step error:', e); }
    scheduleAI(room);
  }, aiDelayMs(room));
}
function propValue(room, idx, forIdx) {
  const space = BOARD[idx];
  let v = room.boardState[idx].mortgaged ? space.mortgage : space.price;
  if (space.type === 'street') {
    const others = GROUP_SPACES[space.group].filter(i => i !== idx);
    if (others.every(i => room.boardState[i].owner === forIdx)) v += space.price * 0.8; // 集滿加成
    if (others.some(i => room.boardState[i].owner === forIdx)) v += space.price * 0.25;
  }
  if (space.type === 'station') {
    const owned = STATIONS.filter(([i]) => room.boardState[i].owner === forIdx).length;
    v += owned * 40;
  }
  return v;
}
function aiEvaluateTrade(room, aiIdx) {
  const t = room.pendingTrade;
  if (room.players[aiIdx].cash < t.requestCash) return false;
  let received = t.offerCash;
  for (const idx of t.offerProps) received += propValue(room, idx, aiIdx);
  let given = t.requestCash;
  for (const idx of t.requestProps) given += propValue(room, idx, t.fromIdx);
  const completesSet = t.offerProps.some(idx => BOARD[idx].type === 'street' &&
    GROUP_SPACES[BOARD[idx].group].filter(i => i !== idx)
      .every(i => room.boardState[i].owner === aiIdx));
  if (completesSet && received >= given * 0.7) return true;
  return received >= given * 0.95;
}
function aiBuildCandidate(room, aiIdx) {
  const ai = room.players[aiIdx];
  const reserve = room.round > 20 ? 250 : 150;
  let best = null;
  for (let g = 0; g < 8; g++) {
    if (!ownsFullSet(room.boardState, aiIdx, g)) continue;
    if (GROUP_SPACES[g].some(i => room.boardState[i].mortgaged)) continue;
    const minH = Math.min(...GROUP_SPACES[g].map(i => room.boardState[i].houses));
    if (minH >= 5) continue;
    const target = GROUP_SPACES[g].find(i => room.boardState[i].houses === minH);
    const cost = BOARD[target].houseCost;
    if (ai.cash - cost < reserve) continue;
    // 優先把房子蓋到 3 棟 (租金跳升), 其次便宜的組
    const score = (minH < 3 ? 100 : 0) - cost / 10 + minH;
    if (!best || score > best.score) best = { spaceIdx: target, score };
  }
  return best;
}
function aiUnmortgageCandidate(room, aiIdx) {
  const ai = room.players[aiIdx];
  if (ai.cash < 500) return null;
  const mortgaged = ownedSpaces(room, aiIdx).filter(i => room.boardState[i].mortgaged);
  if (!mortgaged.length) return null;
  mortgaged.sort((a, b) => BOARD[a].mortgage - BOARD[b].mortgage);
  const idx = mortgaged[0];
  if (ai.cash - Math.ceil(BOARD[idx].mortgage * 1.1) < 300) return null;
  return idx;
}
function aiTradeProposal(room, aiIdx) {
  const ai = room.players[aiIdx];
  if (room.aiTradeTried) return null;
  if (room.round - ai.lastTradeProposalRound < 3) return null;
  for (let g = 0; g < 8; g++) {
    const spaces = GROUP_SPACES[g];
    const mine = spaces.filter(i => room.boardState[i].owner === aiIdx);
    const missing = spaces.filter(i => room.boardState[i].owner !== aiIdx && room.boardState[i].owner >= 0);
    if (mine.length !== spaces.length - 1 || missing.length !== 1) continue;
    const targetIdx = missing[0];
    const ownerIdx = room.boardState[targetIdx].owner;
    if (spaces.some(i => room.boardState[i].houses > 0)) continue;
    const offer = Math.round(BOARD[targetIdx].price * 1.4 / 10) * 10;
    if (ai.cash - offer < 150) continue;
    return { targetIdx: ownerIdx, offerCash: offer, requestCash: 0,
      offerProps: [], requestProps: [targetIdx] };
  }
  return null;
}
function aiRaiseCash(room, aiIdx) {
  // 債務籌錢: 先抵押非成套地產 (便宜優先), 再賣建築, 最後抵押成套地產
  const owned = ownedSpaces(room, aiIdx);
  const mortgageable = owned.filter(i => !room.boardState[i].mortgaged &&
    (BOARD[i].type !== 'street' ||
      GROUP_SPACES[BOARD[i].group].every(j => room.boardState[j].houses === 0)));
  const inSet = i => BOARD[i].type === 'street' && ownsFullSet(room.boardState, aiIdx, BOARD[i].group);
  const nonSet = mortgageable.filter(i => !inSet(i))
    .sort((a, b) => BOARD[a].price - BOARD[b].price);
  if (nonSet.length) { doMortgage(room, room.players[aiIdx], nonSet[0]); return true; }
  const sellable = owned.filter(i => BOARD[i].type === 'street' && room.boardState[i].houses > 0 &&
    room.boardState[i].houses ===
      Math.max(...GROUP_SPACES[BOARD[i].group].map(j => room.boardState[j].houses)));
  if (sellable.length) {
    sellable.sort((a, b) => BOARD[b].houseCost - BOARD[a].houseCost);
    doSellBuilding(room, room.players[aiIdx], sellable[0]);
    return true;
  }
  const rest = mortgageable.sort((a, b) => BOARD[a].price - BOARD[b].price);
  if (rest.length) { doMortgage(room, room.players[aiIdx], rest[0]); return true; }
  return false;
}
function aiStep(room) {
  const aiIdx = aiActorIdx(room);
  if (aiIdx < 0) return;
  const ai = room.players[aiIdx];
  try {
    if (room.pendingTrade) {
      doRespondTrade(room, ai, aiEvaluateTrade(room, aiIdx));
      return;
    }
    if (room.pending && room.pending.type === 'buy') {
      const space = BOARD[room.pending.spaceIdx];
      const completes = space.type === 'street' &&
        GROUP_SPACES[space.group].filter(i => i !== space.idx)
          .every(i => room.boardState[i].owner === aiIdx);
      let reserve = room.round > 20 ? 200 : 120;
      if (completes || space.type === 'station' || space.type === 'utility') reserve = 40;
      const buy = ai.cash >= space.price && (ai.cash - space.price >= reserve || completes);
      doBuy(room, ai, buy);
      return;
    }
    if (room.pending && room.pending.type === 'debt') {
      if (ai.cash >= room.pending.amount) { doPayDebt(room, ai); return; }
      if (raisable(room, aiIdx) < room.pending.amount) { doBankrupt(room, ai); return; }
      if (!aiRaiseCash(room, aiIdx)) doBankrupt(room, ai);
      return;
    }
    if (room.turnPhase === 'jailChoice') {
      const housesOnBoard = room.boardState.reduce((s, st) => s + st.houses, 0);
      const dangerous = room.round > 25 || housesOnBoard >= 12;
      if (ai.jailCardDecks.length && ai.cash < 250) { doUseJailCard(room, ai); return; }
      if (!dangerous && ai.cash > JAIL_FINE + 100) { doPayJail(room, ai); return; }
      if (ai.cash < JAIL_FINE && ai.jailCardDecks.length) { doUseJailCard(room, ai); return; }
      doRollJail(room, ai);
      return;
    }
    if (room.turnPhase === 'preRoll' || room.turnPhase === 'postRoll') {
      const unmort = aiUnmortgageCandidate(room, aiIdx);
      if (unmort != null) { doUnmortgage(room, ai, unmort); return; }
      const build = aiBuildCandidate(room, aiIdx);
      if (build) { doBuild(room, ai, build.spaceIdx); return; }
      if (room.turnPhase === 'preRoll') {
        const proposal = aiTradeProposal(room, aiIdx);
        room.aiTradeTried = true;
        if (proposal) {
          ai.lastTradeProposalRound = room.round;
          doProposeTrade(room, ai, proposal);
          return;
        }
        doRoll(room, ai);
      } else {
        doEndTurn(room, ai);
      }
      return;
    }
  } catch (e) {
    console.error('AI 動作失敗, 嘗試安全動作:', e.message);
    try {
      if (room.pendingTrade) doRespondTrade(room, ai, false);
      else if (room.pending && room.pending.type === 'buy') doBuy(room, ai, false);
      else if (room.pending && room.pending.type === 'debt') doBankrupt(room, ai);
      else if (room.turnPhase === 'postRoll') doEndTurn(room, ai);
      else if (room.turnPhase === 'jailChoice') doRollJail(room, ai);
      else if (room.turnPhase === 'preRoll') doRoll(room, ai);
    } catch (e2) { console.error('AI 安全動作也失敗:', e2.message); }
  }
}

// ---------- 狀態序列化 (個人化) ----------
function publicState(room, you) {
  const now = Date.now();
  const youIdx = you ? playerIndex(room, you) : -1;
  const state = {
    roomCode: room.code,
    phase: room.phase,
    hostId: room.hostId,
    round: room.round,
    maxRounds: MAX_ROUNDS,
    turnPhase: room.turnPhase,
    currentIdx: room.phase === 'playing' ? room.currentIdx : -1,
    currentPlayerId: room.phase === 'playing' ? room.players[room.currentIdx].id : null,
    dice: room.dice,
    doublesCount: room.doublesCount,
    board: BOARD.map((space, idx) => ({
      ...space,
      owner: room.boardState[idx].owner,
      houses: room.boardState[idx].houses,
      mortgaged: room.boardState[idx].mortgaged,
    })),
    players: room.players.map((p, i) => ({
      id: p.id, name: p.name, isAI: p.isAI, isHost: p.id === room.hostId,
      online: p.isAI || (now - p.lastSeen < 10000),
      color: PLAYER_COLORS[i], cash: p.cash, position: p.position,
      inJail: p.inJail, jailTurns: p.jailTurns, jailCards: p.jailCardDecks.length,
      bankrupt: p.bankrupt, netWorth: netWorth(room, i),
      properties: ownedSpaces(room, i), wins: room.wins[p.id] || 0,
    })),
    pending: room.pending ? {
      type: room.pending.type, playerIdx: room.pending.playerIdx,
      spaceIdx: room.pending.spaceIdx != null ? room.pending.spaceIdx : null,
      amount: room.pending.amount || null,
      creditorIdx: room.pending.creditorIdx != null ? room.pending.creditorIdx : null,
      reason: room.pending.reason || null,
    } : null,
    pendingTrade: room.pendingTrade ? { ...room.pendingTrade } : null,
    lastCard: room.lastCard,
    winnerIdx: room.winnerIdx,
    winnerId: room.winnerIdx >= 0 ? room.players[room.winnerIdx].id : null,
    log: room.log.slice(-50),
    you: null,
  };
  if (you) {
    const isCurrent = room.phase === 'playing' && room.currentIdx === youIdx;
    state.you = {
      playerId: you.id, index: youIdx, isHost: you.id === room.hostId, isCurrent,
      legal: {
        canRoll: isCurrent && room.turnPhase === 'preRoll',
        canEndTurn: isCurrent && room.turnPhase === 'postRoll',
        canBuy: !!(room.pending && room.pending.type === 'buy' && room.pending.playerIdx === youIdx),
        canJailChoice: isCurrent && room.turnPhase === 'jailChoice',
        canTrade: isCurrent && ['preRoll', 'postRoll', 'jailChoice'].includes(room.turnPhase),
        canManage: canManage(room, youIdx),
        canBuild: canBuildPhase(room, youIdx),
        inDebt: !!(room.pending && room.pending.type === 'debt' && room.pending.playerIdx === youIdx),
        tradeResponder: !!(room.pendingTrade && room.pendingTrade.toIdx === youIdx),
        tradeProposer: !!(room.pendingTrade && room.pendingTrade.fromIdx === youIdx),
      },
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
    req.on('data', c => {
      size += c.length;
      if (size > 16384) { reject(new GameError('請求內容過大', 413)); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new GameError('JSON 格式錯誤')); }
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

const ACTIONS = ['join', 'ai', 'start', 'rematch', 'roll', 'buy', 'decline', 'end-turn',
  'pay-jail', 'use-jail-card', 'roll-jail', 'build', 'sell-building', 'mortgage',
  'unmortgage', 'trade', 'trade-respond', 'trade-cancel', 'pay-debt', 'bankrupt', 'state'];

function createHandler() {
  return async (req, res) => {
    try {
      const ip = clientIp(req) || 'unknown';
      if (rateLimited(ip)) return sendJson(res, 429, { error: '請求太頻繁，請稍後再試' });
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        // 每次讀取最新 client (方便開發), 失敗時用快取
        try { clientHtml = fs.readFileSync(CLIENT_PATH, 'utf8'); } catch {}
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

      const m = pathname.match(new RegExp('^/api/rooms/([A-Za-z0-9]{5})/(' + ACTIONS.join('|') + ')$'));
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
        switch (action) {
          case 'ai': {
            if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
            if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
            if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
            const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 大亨', true);
            room.players.push(ai);
            log(room, ai.name + ' 加入了房間');
            break;
          }
          case 'start': {
            if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
            if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
            if (room.players.length < 2) throw new GameError('至少需要 2 位玩家（含 AI）才能開始');
            startGame(room);
            break;
          }
          case 'rematch': {
            if (player.id !== room.hostId) throw new GameError('只有房主可以重開遊戲', 403);
            rematch(room);
            break;
          }
          case 'roll': doRoll(room, player); break;
          case 'buy': doBuy(room, player, true); break;
          case 'decline': doBuy(room, player, false); break;
          case 'end-turn': doEndTurn(room, player); break;
          case 'pay-jail': doPayJail(room, player); break;
          case 'use-jail-card': doUseJailCard(room, player); break;
          case 'roll-jail': doRollJail(room, player); break;
          case 'build': doBuild(room, player, body.spaceIdx); break;
          case 'sell-building': doSellBuilding(room, player, body.spaceIdx); break;
          case 'mortgage': doMortgage(room, player, body.spaceIdx); break;
          case 'unmortgage': doUnmortgage(room, player, body.spaceIdx); break;
          case 'trade': doProposeTrade(room, player, body); break;
          case 'trade-respond': doRespondTrade(room, player, body.accept); break;
          case 'trade-cancel': doCancelTrade(room, player); break;
          case 'pay-debt': doPayDebt(room, player); break;
          case 'bankrupt': doBankrupt(room, player); break;
          default: return sendJson(res, 404, { error: '找不到這個路徑' });
        }
        scheduleAI(room);
        return sendJson(res, 200, { ok: true });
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
const PORT = Number(process.env.PORT) || 8796;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('地產大亨線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}

// ---------- 測試用 hooks ----------
function setNextDice(room, dice) { room.forcedDice.push(dice); }
function setNextCard(room, deckName, cardId) {
  // 把指定牌移到牌堆頂 (draw 用 pop)
  for (const pile of [room.decks[deckName], room.discards[deckName]]) {
    const i = pile.indexOf(cardId);
    if (i >= 0) pile.splice(i, 1);
  }
  room.decks[deckName].push(cardId);
}
function setAIDelay(room, ms) { room.aiDelay = ms; }

module.exports = { server, createHandler, rooms, _rooms: rooms, BOARD, GROUPS, GROUP_SPACES,
  CHANCE_CARDS, COMMUNITY_CARDS, calcRent, netWorth, raisable, newRoom, newPlayer,
  startGame, rematch, publicState, GameError, setNextDice, setNextCard, setAIDelay,
  MAX_ROUNDS, START_CASH };
