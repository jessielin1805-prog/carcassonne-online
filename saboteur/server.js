// 矮人礦坑 (Saboteur) 線上對戰伺服器 — Node.js, 僅使用內建模組 (http/fs/path/crypto)
// 啟動: node server.js   (PORT 環境變數可指定埠號, 預設 8788)
// HOST 環境變數或 RENDER 環境存在時綁定 0.0.0.0, 否則綁定 127.0.0.1
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 常數 ----------
const DIRS = [{dx:0,dy:-1},{dx:1,dy:0},{dx:0,dy:1},{dx:-1,dy:0}]; // N,E,S,W
const OPP = [2,3,0,1];
const key = (x,y) => x + ',' + y;
const TOOLS = ['pickaxe','lantern','cart'];
const TOOL_NAMES = { pickaxe:'十字鎬', lantern:'礦燈', cart:'礦車' };
const GOAL_POS = [{x:8,y:-2},{x:8,y:0},{x:8,y:2}];
const BOUNDS = { minX:-4, maxX:12, minY:-6, maxY:6 };
const MAX_ROUNDS = 3;
// 身分牌組: 玩家數 -> [破壞者, 挖金礦矮人] (共 N+1 張, 發 N 張)
const ROLE_DECKS = { 3:[1,3], 4:[1,4], 5:[2,4], 6:[2,5], 7:[3,5], 8:[3,6] };
const HAND_SIZES = { 3:6, 4:6, 5:6, 6:5, 7:5, 8:4 };
const AI_NAMES = ['AI 小礦工','AI 阿鎬','AI 燈籠','AI 推車俠','AI 鑽頭','AI 金牙','AI 石頭'];

// 路徑牌形狀: edges [N,E,S,W] 1=隧道開口
const SHAPES = {
  cross:    [1,1,1,1],
  t:        [0,1,1,1], // 缺 N
  straight: [1,0,1,0], // 直向
  curve:    [1,1,0,0], // N+E
};
function rotateEdges(edges, r) { // r: 0..3 (90 度為單位)
  const out = [0,0,0,0];
  for (let i=0;i<4;i++) out[(i+r)%4] = edges[i];
  return out;
}
function pathCard(shape, orient, dead) {
  return { kind:'path', shape, dead: !!dead, edges: rotateEdges(SHAPES[shape], orient) };
}
// 牌組組成 (共 67 張): 路徑 40 + 破壞工具 9 + 修復 6 + 雙修復 3 + 落石 3 + 地圖 6
function buildDeck() {
  const deck = [];
  // 十字路口 x5
  for (let i=0;i<5;i++) deck.push(pathCard('cross',0,false));
  // T 字路口 x8 (四個方向各 2)
  for (let o=0;o<4;o++) for (let i=0;i<2;i++) deck.push(pathCard('t',o,false));
  // 直路 x8 (直向 4 + 橫向 4)
  for (let i=0;i<4;i++) deck.push(pathCard('straight',0,false));
  for (let i=0;i<4;i++) deck.push(pathCard('straight',1,false));
  // 彎路 x9 (四個方向 3/2/2/2)
  [3,2,2,2].forEach((n,o) => { for (let i=0;i<n;i++) deck.push(pathCard('curve',o,false)); });
  // 死路 x10
  deck.push(pathCard('cross',0,true), pathCard('cross',0,true));
  deck.push(pathCard('t',0,true), pathCard('t',1,true), pathCard('t',2,true));
  deck.push(pathCard('straight',0,true), pathCard('straight',1,true));
  deck.push(pathCard('curve',0,true), pathCard('curve',1,true), pathCard('curve',3,true));
  // 破壞工具 x9 (每種 3)
  for (const t of TOOLS) for (let i=0;i<3;i++) deck.push({ kind:'break', tool:t });
  // 修復工具 x6 (每種 2)
  for (const t of TOOLS) for (let i=0;i<2;i++) deck.push({ kind:'repair', tools:[t] });
  // 雙修復 x3 (任選其一修復)
  deck.push({ kind:'repair', tools:['pickaxe','lantern'] });
  deck.push({ kind:'repair', tools:['lantern','cart'] });
  deck.push({ kind:'repair', tools:['cart','pickaxe'] });
  // 落石 x3, 地圖 x6
  for (let i=0;i<3;i++) deck.push({ kind:'rockfall' });
  for (let i=0;i<6;i++) deck.push({ kind:'map' });
  shuffle(deck);
  return deck;
}
const DECK_TOTAL = 67;
function shuffle(a) {
  for (let i=a.length-1;i>0;i--) { const j = crypto.randomInt(i+1); [a[i],a[j]] = [a[j],a[i]]; }
  return a;
}
function cardName(c) {
  if (c.kind === 'path') {
    const names = { cross:'十字隧道', t:'T字隧道', straight:'直隧道', curve:'彎隧道' };
    return (c.dead ? '死路・' : '') + names[c.shape];
  }
  if (c.kind === 'break') return '破壞' + TOOL_NAMES[c.tool];
  if (c.kind === 'repair') return '修復' + c.tools.map(t => TOOL_NAMES[t]).join('/');
  if (c.kind === 'rockfall') return '落石';
  if (c.kind === 'map') return '地圖';
  return c.kind;
}

// ---------- 棋盤邏輯 ----------
// board: Map key -> {x,y,kind:'start'|'goal'|'path',edges,dead,revealed,isGold,goalIndex}
function newBoard() {
  const board = new Map();
  board.set(key(0,0), { x:0, y:0, kind:'start', edges:[1,1,1,1], dead:false, revealed:true });
  const goldIdx = crypto.randomInt(3);
  GOAL_POS.forEach((p,i) => {
    board.set(key(p.x,p.y), { x:p.x, y:p.y, kind:'goal', edges:[1,1,1,1], dead:false,
      revealed:false, isGold: i===goldIdx, goalIndex:i });
  });
  return board;
}
// 從起點出發、沿隧道可達的格子集合 (死路可進入但不能穿出; 未翻開的終點不可穿越)
function connectedSet(board) {
  const seen = new Set([key(0,0)]);
  const queue = [board.get(key(0,0))];
  while (queue.length) {
    const cell = queue.shift();
    if (cell.dead) continue; // 死路: 隧道在此中斷
    if (cell.kind === 'goal' && !cell.revealed) continue;
    for (let d=0;d<4;d++) {
      if (!cell.edges[d]) continue;
      const nk = key(cell.x+DIRS[d].dx, cell.y+DIRS[d].dy);
      const n = board.get(nk);
      if (!n || seen.has(nk)) continue;
      if (!n.edges[OPP[d]]) continue;
      seen.add(nk);
      queue.push(n);
    }
  }
  return seen;
}
// 檢查路徑牌放置合法性; rotation 為 0 或 180 (牌面旋轉 180 度)
function placementLegal(board, card, x, y, rotation) {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < BOUNDS.minX || x > BOUNDS.maxX || y < BOUNDS.minY || y > BOUNDS.maxY) return false;
  if (board.has(key(x,y))) return false;
  const edges = rotation === 180 ? rotateEdges(card.edges, 2) : card.edges;
  let adjacent = false;
  for (let d=0;d<4;d++) {
    const n = board.get(key(x+DIRS[d].dx, y+DIRS[d].dy));
    if (!n) continue;
    adjacent = true;
    if (!!edges[d] !== !!n.edges[OPP[d]]) return false; // 相接邊必須吻合
  }
  if (!adjacent) return false;
  // 必須能透過隧道連回起點: 至少一個相鄰格子是「已連通且非死路」且開口相通
  const conn = connectedSet(board);
  for (let d=0;d<4;d++) {
    if (!edges[d]) continue;
    const nk = key(x+DIRS[d].dx, y+DIRS[d].dy);
    const n = board.get(nk);
    if (!n || !n.edges[OPP[d]]) continue;
    if (n.dead) continue;
    if (n.kind === 'goal' && !n.revealed) continue; // 不能只靠未翻開的終點連通
    if (conn.has(nk)) return true;
  }
  return false;
}
function legalPlacements(board, card) {
  const candidates = new Set();
  for (const cell of board.values()) {
    for (let d=0;d<4;d++) {
      const cx = cell.x+DIRS[d].dx, cy = cell.y+DIRS[d].dy;
      if (!board.has(key(cx,cy))) candidates.add(key(cx,cy));
    }
  }
  const out = [];
  for (const k of candidates) {
    const [x,y] = k.split(',').map(Number);
    for (const rotation of [0,180]) {
      if (placementLegal(board, card, x, y, rotation)) out.push({ x, y, rotation });
    }
  }
  return out;
}

// ---------- 房間 ----------
const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 200;
function randCode() {
  let c = '';
  for (let i=0;i<5;i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return c;
}
function randHex(n) { return crypto.randomBytes(n).toString('hex'); }
function evictRooms() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > 2*60*60*1000) { if (room.aiTimer) clearTimeout(room.aiTimer); rooms.delete(code); }
  }
}
function log(room, msg) {
  room.log.push(msg);
  if (room.log.length > 80) room.log.splice(0, room.log.length - 80);
}
function newPlayer(name, isAI) {
  return { id: randHex(6), name, token: isAI ? null : randHex(16), isAI: !!isAI,
    score: 0, role: null, hand: [], broken: { pickaxe:false, lantern:false, cart:false },
    knownGoals: {}, lastSeen: Date.now() };
}
function newRoom(hostName) {
  evictRooms();
  if (rooms.size >= MAX_ROOMS) return null;
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host], phase: 'lobby',
    board: new Map(), deck: [], discardCount: 0, currentIdx: 0,
    round: 0, roundWinner: null, lastRoundScores: {}, suspicion: {},
    log: [], aiTimer: null, createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, hostName + ' 建立了房間');
  return { room, player: host };
}
function currentPlayer(room) { return room.players[room.currentIdx]; }
function hasBroken(p) { return TOOLS.some(t => p.broken[t]); }

function startRound(room) {
  const n = room.players.length;
  const [sab, dig] = ROLE_DECKS[n];
  const roles = shuffle([...Array(sab).fill('saboteur'), ...Array(dig).fill('digger')]);
  room.board = newBoard();
  room.deck = buildDeck();
  room.discardCount = 0;
  room.suspicion = {};
  room.roundWinner = null;
  room.lastRoundScores = {};
  const handSize = HAND_SIZES[n];
  room.players.forEach((p, i) => {
    p.role = roles[i];
    p.hand = room.deck.splice(0, handSize);
    p.broken = { pickaxe:false, lantern:false, cart:false };
    p.knownGoals = {};
  });
  room.currentIdx = (room.round - 1) % n; // 起始玩家輪替
  room.phase = 'playing';
  log(room, '第 ' + room.round + ' 回合開始！由 ' + currentPlayer(room).name + ' 先出牌');
  scheduleAI(room);
}
function startMatch(room) {
  for (const p of room.players) p.score = 0;
  room.round = 1;
  startRound(room);
}
function endRound(room, winner, connector) {
  room.roundWinner = winner;
  room.lastRoundScores = {};
  const sabCount = room.players.filter(p => p.role === 'saboteur').length;
  for (const p of room.players) {
    let pts = 0;
    if (winner === 'diggers' && p.role === 'digger') pts = 3 + (connector && connector.id === p.id ? 1 : 0);
    if (winner === 'saboteurs' && p.role === 'saboteur') pts = sabCount <= 1 ? 4 : 3;
    p.score += pts;
    room.lastRoundScores[p.id] = pts;
  }
  if (winner === 'diggers') log(room, '⛏️ 挖到金礦了！挖金礦矮人獲勝' + (connector ? '（' + connector.name + ' 接通金礦）' : ''));
  else log(room, '🕳️ 牌抽完了還沒挖到金礦，破壞者獲勝！');
  room.phase = room.round >= MAX_ROUNDS ? 'finished' : 'roundEnd';
  if (room.phase === 'finished') {
    const ranked = [...room.players].sort((a,b) => b.score - a.score);
    log(room, '🏆 比賽結束！冠軍：' + ranked[0].name + '（' + ranked[0].score + ' 塊金礦）');
  }
}
function advanceTurn(room) {
  // 輪到下一位; 手牌空且牌堆空的玩家跳過
  for (let step=0; step<room.players.length; step++) {
    room.currentIdx = (room.currentIdx + 1) % room.players.length;
    const p = currentPlayer(room);
    if (p.hand.length > 0) break;
    log(room, p.name + ' 沒有手牌，跳過回合');
  }
  scheduleAI(room);
}

class GameError extends Error { constructor(msg, status=400) { super(msg); this.status = status; } }

// 執行一次出牌。action: {type:'path',x,y,rotation}|{type:'break',targetPlayerId,tool}|
// {type:'repair',targetPlayerId,tool}|{type:'rockfall',x,y}|{type:'map',goalIndex}|{type:'discard'}
function applyPlay(room, player, cardIndex, action) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= player.hand.length) {
    throw new GameError('手牌編號不正確');
  }
  if (!action || typeof action.type !== 'string') throw new GameError('動作參數不正確');
  const card = player.hand[cardIndex];
  let peek = null;
  let connector = null;
  let goldReached = false;

  if (action.type === 'discard') {
    log(room, player.name + ' 棄掉一張牌');
    room.discardCount++;
  } else if (action.type === 'path') {
    if (card.kind !== 'path') throw new GameError('這張不是路徑牌');
    if (hasBroken(player)) throw new GameError('你的工具壞了，不能放置路徑牌（先修復或改出行動牌/棄牌）');
    const rotation = action.rotation === 180 ? 180 : 0;
    if (!placementLegal(room.board, card, action.x, action.y, rotation)) {
      throw new GameError('這個位置不能放（邊緣不吻合、未相鄰，或隧道沒有連回起點）');
    }
    const edges = rotation === 180 ? rotateEdges(card.edges, 2) : card.edges.slice();
    room.board.set(key(action.x, action.y), { x:action.x, y:action.y, kind:'path', edges, dead: card.dead, revealed:true });
    log(room, player.name + ' 放置了「' + cardName(card) + '」');
    if (card.dead) room.suspicion[player.id] = (room.suspicion[player.id] || 0) + 1;
    // 檢查是否接通終點牌
    for (let d=0;d<4;d++) {
      if (!edges[d]) continue;
      const n = room.board.get(key(action.x+DIRS[d].dx, action.y+DIRS[d].dy));
      if (n && n.kind === 'goal' && !n.revealed && n.edges[OPP[d]]) {
        n.revealed = true;
        if (n.isGold) { goldReached = true; connector = player; }
        else log(room, '翻開終點牌……是石頭！繼續往其他終點挖');
      }
    }
  } else if (action.type === 'break') {
    if (card.kind !== 'break') throw new GameError('這張不是破壞工具牌');
    if (action.tool !== card.tool) throw new GameError('破壞的工具種類與牌面不符');
    const target = room.players.find(p => p.id === action.targetPlayerId);
    if (!target) throw new GameError('找不到目標玩家');
    if (target.id === player.id) throw new GameError('不能破壞自己的工具');
    if (target.broken[card.tool]) throw new GameError(target.name + ' 的' + TOOL_NAMES[card.tool] + '已經壞了');
    target.broken[card.tool] = true;
    room.discardCount++;
    room.suspicion[player.id] = (room.suspicion[player.id] || 0) + 1;
    log(room, player.name + ' 破壞了 ' + target.name + ' 的' + TOOL_NAMES[card.tool] + '！');
  } else if (action.type === 'repair') {
    if (card.kind !== 'repair') throw new GameError('這張不是修復工具牌');
    if (!card.tools.includes(action.tool)) throw new GameError('這張牌不能修復該工具');
    const target = room.players.find(p => p.id === action.targetPlayerId);
    if (!target) throw new GameError('找不到目標玩家');
    if (!target.broken[action.tool]) throw new GameError(target.name + ' 的' + TOOL_NAMES[action.tool] + '沒有壞');
    target.broken[action.tool] = false;
    room.discardCount++;
    log(room, player.name + ' 修復了 ' + target.name + ' 的' + TOOL_NAMES[action.tool]);
  } else if (action.type === 'rockfall') {
    if (card.kind !== 'rockfall') throw new GameError('這張不是落石牌');
    const cell = room.board.get(key(action.x, action.y));
    if (!cell || cell.kind !== 'path') throw new GameError('落石只能移除已放置的路徑牌');
    room.board.delete(key(action.x, action.y));
    room.discardCount += 2; // 落石牌 + 被移除的路徑牌
    log(room, player.name + ' 使用落石，移除了 (' + action.x + ',' + action.y + ') 的路徑牌');
  } else if (action.type === 'map') {
    if (card.kind !== 'map') throw new GameError('這張不是地圖牌');
    const goal = [...room.board.values()].find(c => c.kind === 'goal' && c.goalIndex === action.goalIndex);
    if (!goal) throw new GameError('找不到該終點牌');
    player.knownGoals[action.goalIndex] = goal.isGold ? 'gold' : 'stone';
    peek = { goalIndex: action.goalIndex, isGold: goal.isGold };
    room.discardCount++;
    log(room, player.name + ' 使用地圖偷看了一張終點牌');
  } else {
    throw new GameError('未知的動作類型');
  }

  // 移除手牌並補牌
  player.hand.splice(cardIndex, 1);
  if (room.deck.length > 0) player.hand.push(room.deck.pop());

  if (goldReached) { endRound(room, 'diggers', connector); return { peek }; }
  if (room.deck.length === 0 && room.players.every(p => p.hand.length === 0)) {
    endRound(room, 'saboteurs', null);
    return { peek };
  }
  advanceTurn(room);
  return { peek };
}

// ---------- AI ----------
function aiTargetGoal(room, ai) {
  // 已知金礦優先; 否則最近的未翻開終點
  for (const [idx, v] of Object.entries(ai.knownGoals)) {
    if (v === 'gold') return GOAL_POS[Number(idx)];
  }
  const unrevealed = [...room.board.values()].filter(c => c.kind === 'goal' && !c.revealed);
  if (!unrevealed.length) return GOAL_POS[1];
  // 以已連通網路最東端為基準挑最近者
  const conn = connectedSet(room.board);
  let frontier = { x:0, y:0 };
  for (const k of conn) { const [x,y] = k.split(',').map(Number); if (x > frontier.x) frontier = {x,y}; }
  unrevealed.sort((a,b) =>
    (Math.abs(a.x-frontier.x)+Math.abs(a.y-frontier.y)) - (Math.abs(b.x-frontier.x)+Math.abs(b.y-frontier.y)));
  return unrevealed[0];
}
function placementScore(room, ai, card, pl, target) {
  // 模擬放置後: 新格到目標距離越小越好; 接通終點大加分
  let score = -3 * (Math.abs(pl.x - target.x) + Math.abs(pl.y - target.y)) + pl.x * 1.2;
  const edges = pl.rotation === 180 ? rotateEdges(card.edges, 2) : card.edges;
  for (let d=0;d<4;d++) {
    if (!edges[d]) continue;
    const n = room.board.get(key(pl.x+DIRS[d].dx, pl.y+DIRS[d].dy));
    if (n && n.kind === 'goal' && !n.revealed) {
      const known = ai.knownGoals[n.goalIndex];
      if (known === 'gold') score += 100;
      else if (known === 'stone') score += 4; // 翻開石頭可通行, 但不如找金礦
      else score += 40; // 未知終點值得一試
    }
  }
  // 開口朝東/朝目標方向加分
  if (edges[1]) score += 1.5;
  return score + Math.random() * 0.6;
}
function aiChoose(room, ai) {
  const hand = ai.hand;
  const idxOf = pred => hand.findIndex(pred);
  const others = room.players.filter(p => p.id !== ai.id);
  const suspicion = p => room.suspicion[p.id] || 0;
  const isSab = ai.role === 'saboteur';

  // 1) 自己工具壞了先修
  if (hasBroken(ai)) {
    const ri = idxOf(c => c.kind === 'repair' && c.tools.some(t => ai.broken[t]));
    if (ri >= 0) {
      const tool = hand[ri].tools.find(t => ai.broken[t]);
      return { cardIndex: ri, action: { type:'repair', targetPlayerId: ai.id, tool } };
    }
  }

  const pathMoves = [];
  if (!hasBroken(ai)) {
    hand.forEach((c, i) => {
      if (c.kind !== 'path') return;
      for (const pl of legalPlacements(room.board, c)) pathMoves.push({ cardIndex:i, card:c, ...pl });
    });
  }
  const target = aiTargetGoal(room, ai);

  if (!isSab) {
    // 挖金礦矮人: 放好路徑往目標推進
    const good = pathMoves.filter(m => !m.card.dead);
    if (good.length) {
      good.sort((a,b) => placementScore(room, ai, b.card, b, target) - placementScore(room, ai, a.card, a, target));
      const m = good[0];
      return { cardIndex: m.cardIndex, action: { type:'path', x:m.x, y:m.y, rotation:m.rotation } };
    }
    // 地圖偷看未知終點
    const mi = idxOf(c => c.kind === 'map');
    const unknownGoal = [...room.board.values()].find(c => c.kind==='goal' && !c.revealed && !(c.goalIndex in ai.knownGoals));
    if (mi >= 0 && unknownGoal) return { cardIndex: mi, action: { type:'map', goalIndex: unknownGoal.goalIndex } };
    // 修復隊友 (不修可疑者)
    const ri = idxOf(c => c.kind === 'repair');
    if (ri >= 0) {
      const mate = others.find(p => suspicion(p) === 0 && hand[ri].tools.some(t => p.broken[t]));
      if (mate) return { cardIndex: ri, action: { type:'repair', targetPlayerId: mate.id, tool: hand[ri].tools.find(t => mate.broken[t]) } };
    }
    // 落石移除堵路的死路
    const ki = idxOf(c => c.kind === 'rockfall');
    if (ki >= 0) {
      const conn = connectedSet(room.board);
      const deadCell = [...room.board.values()].find(c => c.kind==='path' && c.dead && conn.has(key(c.x,c.y)));
      if (deadCell) return { cardIndex: ki, action: { type:'rockfall', x:deadCell.x, y:deadCell.y } };
    }
    // 破壞可疑者工具
    const bi = idxOf(c => c.kind === 'break');
    if (bi >= 0) {
      const suspects = others.filter(p => suspicion(p) >= 1 && !p.broken[hand[bi].tool])
        .sort((a,b) => suspicion(b) - suspicion(a));
      if (suspects.length) return { cardIndex: bi, action: { type:'break', targetPlayerId: suspects[0].id, tool: hand[bi].tool } };
    }
    // 棄牌: 死路優先, 其次破壞牌
    let di = idxOf(c => c.kind === 'path' && c.dead);
    if (di < 0) di = idxOf(c => c.kind === 'break');
    if (di < 0) di = 0;
    return { cardIndex: di, action: { type:'discard' } };
  }

  // ---- 破壞者 ----
  // 偶爾裝好人放好路徑 (回合早期)
  const turnCount = room.log.length;
  if (Math.random() < 0.22 && turnCount < room.players.length * 3) {
    const good = pathMoves.filter(m => !m.card.dead);
    if (good.length) {
      good.sort((a,b) => placementScore(room, ai, a.card, a, target) - placementScore(room, ai, b.card, b, target));
      const m = good[0]; // 選最沒幫助的好路徑
      return { cardIndex: m.cardIndex, action: { type:'path', x:m.x, y:m.y, rotation:m.rotation } };
    }
  }
  // 放死路堵路: 挑靠近目標/東側前線的位置
  const deadMoves = pathMoves.filter(m => m.card.dead);
  if (deadMoves.length) {
    deadMoves.sort((a,b) => (b.x - a.x) || ((Math.abs(a.x-target.x)+Math.abs(a.y-target.y)) - (Math.abs(b.x-target.x)+Math.abs(b.y-target.y))));
    const m = deadMoves[0];
    return { cardIndex: m.cardIndex, action: { type:'path', x:m.x, y:m.y, rotation:m.rotation } };
  }
  // 破壞挖礦者工具 (挑不可疑、工具完好者)
  const bi = idxOf(c => c.kind === 'break');
  if (bi >= 0) {
    const victims = others.filter(p => !p.broken[hand[bi].tool] && suspicion(p) === 0);
    const pool = victims.length ? victims : others.filter(p => !p.broken[hand[bi].tool]);
    if (pool.length) {
      const v = pool[Math.floor(Math.random()*pool.length)];
      return { cardIndex: bi, action: { type:'break', targetPlayerId: v.id, tool: hand[bi].tool } };
    }
  }
  // 落石拆掉最東邊的關鍵路徑
  const ki = idxOf(c => c.kind === 'rockfall');
  if (ki >= 0) {
    const conn = connectedSet(room.board);
    const cells = [...room.board.values()].filter(c => c.kind==='path' && !c.dead && conn.has(key(c.x,c.y)) && c.x >= 4)
      .sort((a,b) => b.x - a.x);
    if (cells.length) return { cardIndex: ki, action: { type:'rockfall', x:cells[0].x, y:cells[0].y } };
  }
  // 地圖偷看 (知道金礦在哪才能避開)
  const mi = idxOf(c => c.kind === 'map');
  const unknownGoal = [...room.board.values()].find(c => c.kind==='goal' && !c.revealed && !(c.goalIndex in ai.knownGoals));
  if (mi >= 0 && unknownGoal) return { cardIndex: mi, action: { type:'map', goalIndex: unknownGoal.goalIndex } };
  // 棄掉好路徑牌 (十字/T 優先), 不讓挖礦者用
  let di = idxOf(c => c.kind === 'path' && !c.dead && (c.shape === 'cross' || c.shape === 't'));
  if (di < 0) di = idxOf(c => c.kind === 'path' && !c.dead);
  if (di < 0) di = idxOf(c => c.kind === 'repair');
  if (di < 0) di = 0;
  return { cardIndex: di, action: { type:'discard' } };
}
function aiMove(room) {
  const ai = currentPlayer(room);
  if (!ai || !ai.isAI || room.phase !== 'playing') return;
  if (ai.hand.length === 0) { advanceTurn(room); return; }
  try {
    const move = aiChoose(room, ai);
    applyPlay(room, ai, move.cardIndex, move.action);
  } catch (e) {
    console.error('AI 出牌失敗, 改為棄牌:', e.message);
    try { applyPlay(room, ai, 0, { type:'discard' }); }
    catch (e2) { console.error('AI 棄牌也失敗:', e2.message); }
  }
}
function scheduleAI(room) {
  if (room.phase !== 'playing') return;
  const cur = currentPlayer(room);
  if (!cur || !cur.isAI || room.aiTimer) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiMove(room); } catch (e) { console.error('AI move error:', e); }
  }, 800);
}

// ---------- 狀態序列化 (個人化: 手牌/身分/偷看結果僅本人可見) ----------
function publicState(room, you) {
  const now = Date.now();
  const revealRoles = room.phase === 'roundEnd' || room.phase === 'finished';
  const state = {
    roomCode: room.code,
    phase: room.phase,
    hostId: room.hostId,
    round: room.round,
    maxRounds: MAX_ROUNDS,
    roundWinner: room.roundWinner,
    lastRoundScores: room.lastRoundScores,
    players: room.players.map(p => ({
      id: p.id, name: p.name, score: p.score, isAI: p.isAI,
      isHost: p.id === room.hostId, online: p.isAI || (now - p.lastSeen < 10000),
      handCount: p.hand.length, broken: p.broken,
      role: revealRoles ? p.role : null,
    })),
    board: [...room.board.values()].map(c => ({
      x:c.x, y:c.y, kind:c.kind, edges:c.edges, dead:!!c.dead,
      revealed: c.kind === 'goal' ? c.revealed : true,
      isGold: c.kind === 'goal' && c.revealed ? c.isGold : null,
      goalIndex: c.kind === 'goal' ? c.goalIndex : null,
    })),
    deckCount: room.deck.length,
    discardCount: room.discardCount,
    deckTotal: DECK_TOTAL,
    currentPlayerId: room.phase === 'playing' ? currentPlayer(room).id : null,
    log: room.log.slice(-40),
    you: null,
  };
  if (you) {
    const isCurrent = room.phase === 'playing' && currentPlayer(room).id === you.id;
    state.you = {
      playerId: you.id, isHost: you.id === room.hostId, isCurrent,
      role: room.phase === 'lobby' ? null : you.role,
      hand: you.hand, knownGoals: you.knownGoals, broken: you.broken,
      legalPlacements: isCurrent && !hasBroken(you)
        ? you.hand.map(c => c.kind === 'path' ? legalPlacements(room.board, c) : [])
        : you.hand.map(() => []),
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

const server = http.createServer(async (req, res) => {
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

    const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|start|play|next-round|rematch|state)$/);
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
        if (room.players.length >= 8) return sendJson(res, 400, { error: '房間已滿（最多 8 人）' });
        const p = newPlayer(cleanNickname(body.nickname), false);
        room.players.push(p);
        log(room, p.name + ' 加入了房間');
        return sendJson(res, 200, { playerId: p.id, token: p.token });
      }
      const player = authPlayer(room, body.token || '');
      if (action === 'ai') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
        if (room.players.length >= 8) throw new GameError('房間已滿（最多 8 人）');
        const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 礦工', true);
        room.players.push(ai);
        log(room, ai.name + ' 加入了房間');
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'start') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
        if (room.players.length < 3) throw new GameError('至少需要 3 位玩家（含 AI）才能開始');
        startMatch(room);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'play') {
        const result = applyPlay(room, player, body.cardIndex, body.action);
        return sendJson(res, 200, { ok: true, peek: result.peek });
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
        room.board = new Map(); room.deck = []; room.discardCount = 0; room.round = 0;
        room.roundWinner = null; room.lastRoundScores = {};
        for (const p of room.players) {
          p.score = 0; p.role = null; p.hand = []; p.knownGoals = {};
          p.broken = { pickaxe:false, lantern:false, cart:false };
        }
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
});

const PORT = Number(process.env.PORT) || 8788;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('矮人礦坑線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}
module.exports = { server, rooms, newRoom, newPlayer, startMatch, startRound, applyPlay,
  buildDeck, legalPlacements, placementLegal, connectedSet, publicState, GameError,
  ROLE_DECKS, HAND_SIZES, DECK_TOTAL, pathCard };
