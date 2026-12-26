// 天空貓城 (Cat Earth-inspired) 線上對戰伺服器 — Node.js, 僅使用內建模組
// 啟動: node server.js (PORT 預設 8789; HOST 或 RENDER 存在時綁 0.0.0.0)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class GameError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- 常數 ----------
const SIZE = 11;
const CENTER = { x: 5, y: 5 };
const DIRS = [{dx:0,dy:-1,name:'北'},{dx:1,dy:0,name:'東'},{dx:0,dy:1,name:'南'},{dx:-1,dy:0,name:'西'}];
const HOUSES_PER = { 2:10, 3:8, 4:6 };
const TREES_PER = { 2:2, 3:1, 4:1 };
const MAX_CATS = 4;
const HAND_LIMIT = 4;
const MAX_PLAYS = 4;
const MAX_TURNS = 300;
const PLAYER_COLORS = ['#e74c3c', '#3498db', '#f39c12', '#27ae60'];
const AI_NAMES = ['AI 喵喵', 'AI 肉球', 'AI 尾巴'];
const key = (x,y) => x + ',' + y;
const inBoard = (x,y) => x >= 0 && x < SIZE && y >= 0 && y < SIZE;
const edgeDist = (x,y) => Math.min(x, SIZE-1-x, y, SIZE-1-y);

function shuffle(a) {
  for (let i=a.length-1;i>0;i--) { const j = crypto.randomInt(i+1); [a[i],a[j]] = [a[j],a[i]]; }
  return a;
}

// 移動牌型: steps 為相對方向字串 F=前方 R=右 L=左 (可旋轉 4 方向)
const MOVE_PATTERNS = [
  ['F',3,'直走 1 格'], ['FF',4,'直走 2 格'], ['FFF',3,'直走 3 格'],
  ['FFR',2,'前 2 右 1'], ['FFL',2,'前 2 左 1'],
  ['FRR',2,'前 1 右 2'], ['FLL',2,'前 1 左 2'],
  ['FFFR',2,'前 3 右 1'], ['FFFL',2,'前 3 左 1'],
  ['FFRR',2,'前 2 右 2'], ['FFLL',2,'前 2 左 2'],
  ['FRF',1,'之字右'], ['FLF',1,'之字左'],
  ['RFF',1,'右 1 前 2'], ['LFF',1,'左 1 前 2'],
]; // 移動牌共 30 張
let cardSeq = 0;
function buildDeck() {
  const deck = [];
  for (const [steps, count, name] of MOVE_PATTERNS) {
    for (let i=0;i<count;i++) deck.push({ id: ++cardSeq, kind:'move', steps, name });
  }
  for (let i=0;i<3;i++) deck.push({ id: ++cardSeq, kind:'teleport', name:'傳送' });
  for (let i=0;i<3;i++) deck.push({ id: ++cardSeq, kind:'catnip', name:'貓薄荷' });
  for (let i=0;i<4;i++) deck.push({ id: ++cardSeq, kind:'swap', name:'房屋交換' });
  return shuffle(deck);
}
const DECK_TOTAL = 40;
function cardName(c) { return c.name || c.kind; }

// 相對步伐轉絕對方向序列 (rotation: 0=北 1=東 2=南 3=西 為前方)
function patternDirs(steps, rotation) {
  return [...steps].map(ch => {
    if (ch === 'F') return rotation;
    if (ch === 'R') return (rotation + 1) % 4;
    if (ch === 'L') return (rotation + 3) % 4;
    return (rotation + 2) % 4; // B
  });
}

// ---------- 棋盤模擬 ----------
// state-like: { houses:[{x,y,ownerId}], trees:[{x,y}], cats:[{x,y}] }
function cloneBoard(b) {
  return {
    houses: b.houses.map(h => ({...h})),
    trees: b.trees.map(t => ({...t})),
    cats: b.cats.map(c => ({...c})),
  };
}
function houseAt(b, x, y) { return b.houses.find(h => h.x===x && h.y===y); }
function treeAt(b, x, y) { return b.trees.some(t => t.x===x && t.y===y); }
function catAt(b, x, y, exceptIdx) {
  return b.cats.some((c,i) => i !== exceptIdx && c.x===x && c.y===y);
}
function isEmpty(b, x, y) {
  return inBoard(x,y) && !houseAt(b,x,y) && !treeAt(b,x,y) && !catAt(b,x,y,-1);
}
function nearestEmpty(b) {
  // 距中心最近的空格 (曼哈頓距離, 同距時靠近中心列優先)
  let best = null, bestScore = Infinity;
  for (let y=0;y<SIZE;y++) for (let x=0;x<SIZE;x++) {
    if (!isEmpty(b,x,y)) continue;
    const d = Math.abs(x-CENTER.x) + Math.abs(y-CENTER.y);
    const score = d * 100 + Math.abs(x-CENTER.x);
    if (score < bestScore) { bestScore = score; best = {x,y}; }
  }
  return best;
}
// 模擬貓沿方向序列移動 (含推房子/連鎖推/推出邊界)。成功回傳新棋盤與路徑, 失敗回傳 null。
function simulateMove(board, catIndex, dirs) {
  const b = cloneBoard(board);
  const cat = b.cats[catIndex];
  if (!cat) return null;
  const path = [{x:cat.x, y:cat.y}];
  const pushedOff = []; // ownerIds
  for (const d of dirs) {
    const nx = cat.x + DIRS[d].dx, ny = cat.y + DIRS[d].dy;
    if (!inBoard(nx,ny)) return null;               // 貓不能走出棋盤
    if (treeAt(b,nx,ny)) return null;               // 貓不能上樹
    if (catAt(b,nx,ny,catIndex)) return null;       // 貓不能撞貓
    if (houseAt(b,nx,ny)) {
      // 連鎖: 收集同方向連續房子
      const chain = [];
      let cx = nx, cy = ny;
      while (inBoard(cx,cy) && houseAt(b,cx,cy)) {
        chain.push(houseAt(b,cx,cy));
        cx += DIRS[d].dx; cy += DIRS[d].dy;
      }
      if (inBoard(cx,cy)) {
        if (treeAt(b,cx,cy) || catAt(b,cx,cy,catIndex)) return null; // 推不動
        // 全部往前移一格 (由遠而近)
        for (let i=chain.length-1;i>=0;i--) { chain[i].x += DIRS[d].dx; chain[i].y += DIRS[d].dy; }
      } else {
        // 最遠的房子被推出天空島
        const fallen = chain[chain.length-1];
        pushedOff.push(fallen.ownerId);
        b.houses = b.houses.filter(h => h !== fallen);
        for (let i=chain.length-2;i>=0;i--) { chain[i].x += DIRS[d].dx; chain[i].y += DIRS[d].dy; }
      }
    }
    cat.x = nx; cat.y = ny;
    path.push({x:nx, y:ny});
  }
  return { board: b, path, pushedOff };
}
function legalMoveOptions(board, card) {
  const out = [];
  if (card.kind !== 'move') return out;
  board.cats.forEach((cat, catIndex) => {
    for (let rotation=0; rotation<4; rotation++) {
      const sim = simulateMove(board, catIndex, patternDirs(card.steps, rotation));
      if (sim) out.push({ catIndex, rotation, path: sim.path, dest: sim.path[sim.path.length-1], pushedOff: sim.pushedOff });
    }
  });
  return out;
}
function setupValidSquares(room, kind) {
  const out = [];
  for (let y=0;y<SIZE;y++) for (let x=0;x<SIZE;x++) {
    if (x===CENTER.x && y===CENTER.y) continue;
    if (!isEmpty(room, x, y)) continue;
    if (kind === 'house' && (x===0 || y===0 || x===SIZE-1 || y===SIZE-1)) continue;
    out.push({x,y});
  }
  return out;
}
function housesOf(room, playerId) { return room.houses.filter(h => h.ownerId === playerId).length; }

// ---------- 房間 ----------
const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 200;
function randCode() {
  let c = '';
  for (let i=0;i<5;i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return c;
}
const randHex = n => crypto.randomBytes(n).toString('hex');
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
function newPlayer(name, isAI, colorIdx) {
  return { id: randHex(6), name, token: isAI ? null : randHex(16), isAI: !!isAI,
    color: PLAYER_COLORS[colorIdx % 4], hand: [], eliminated: false, lastSeen: Date.now() };
}
function newRoom(hostName) {
  evictRooms();
  if (rooms.size >= MAX_ROOMS) return null;
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const host = newPlayer(hostName, false, 0);
  const room = {
    code, hostId: host.id, players: [host], phase: 'lobby', mode: 'rush',
    houses: [], trees: [], cats: [{...CENTER}],
    deck: [], discard: [], currentIdx: 0, cardsPlayed: 0, awaitingDiscard: false,
    setupRemaining: {}, totalTurns: 0, catsAdded: 0, winners: null,
    log: [], aiTimer: null, createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, hostName + ' 建立了房間');
  return { room, player: host };
}
const currentPlayer = room => room.players[room.currentIdx];
const playerName = (room, id) => (room.players.find(p => p.id===id) || {}).name || '玩家';

function startMatch(room) {
  const n = room.players.length;
  room.houses = []; room.trees = []; room.cats = [{...CENTER}];
  room.deck = buildDeck(); room.discard = [];
  room.totalTurns = 0; room.catsAdded = 0; room.winners = null;
  room.cardsPlayed = 0; room.awaitingDiscard = false;
  // 起始手牌: 每人 2 張移動牌 (從牌堆挑出, 其餘洗回)
  const moves = room.deck.filter(c => c.kind === 'move');
  const rest = room.deck.filter(c => c.kind !== 'move');
  room.players.forEach((p, i) => {
    p.eliminated = false;
    p.hand = moves.splice(0, 2);
    p.color = PLAYER_COLORS[i % 4];
  });
  room.deck = shuffle([...moves, ...rest]);
  room.setupRemaining = {};
  for (const p of room.players) room.setupRemaining[p.id] = HOUSES_PER[n];
  room.currentIdx = 0;
  room.phase = 'setupHouses';
  log(room, '遊戲開始！先輪流放置房子（每人 ' + HOUSES_PER[n] + ' 棟），由 ' + currentPlayer(room).name + ' 先放');
  scheduleAI(room);
}
function setupQuotaDone(room) {
  return room.players.every(p => (room.setupRemaining[p.id] || 0) <= 0);
}
function advanceSetup(room) {
  if (setupQuotaDone(room)) {
    if (room.phase === 'setupHouses') {
      const n = room.players.length;
      room.setupRemaining = {};
      for (const p of room.players) room.setupRemaining[p.id] = TREES_PER[n];
      room.currentIdx = 0;
      room.phase = 'setupTrees';
      log(room, '房子放好了！接著輪流種樹（每人 ' + TREES_PER[n] + ' 棵），樹可以擋住貓咪');
      scheduleAI(room);
      return;
    }
    // 設置完成, 正式開始
    room.phase = 'playing';
    room.currentIdx = 0;
    log(room, '設置完成，巨貓出發！模式：' + (room.mode === 'calm' ? '冷靜（每回合抽 1 張）' : '暴衝（每回合抽 2 張）'));
    beginTurn(room);
    return;
  }
  // 下一位還有額度的玩家
  do { room.currentIdx = (room.currentIdx + 1) % room.players.length; }
  while ((room.setupRemaining[currentPlayer(room).id] || 0) <= 0);
  scheduleAI(room);
}
function applyPlace(room, player, x, y) {
  if (room.phase !== 'setupHouses' && room.phase !== 'setupTrees') throw new GameError('現在不是放置階段');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你放置', 403);
  if (!Number.isInteger(x) || !Number.isInteger(y) || !inBoard(x,y)) throw new GameError('位置不合法');
  const kind = room.phase === 'setupHouses' ? 'house' : 'tree';
  const valid = setupValidSquares(room, kind).some(s => s.x===x && s.y===y);
  if (!valid) throw new GameError(kind === 'house' ? '這裡不能放房子（不能放中央與最外圈）' : '這裡不能種樹');
  if (kind === 'house') room.houses.push({ x, y, ownerId: player.id });
  else room.trees.push({ x, y });
  room.setupRemaining[player.id]--;
  advanceSetup(room);
  return { ok: true };
}

// ---------- 抽牌 / 回合 ----------
function drawCards(room, player, count) {
  for (let i=0;i<count;i++) {
    if (room.deck.length === 0) {
      if (room.discard.length === 0) return;
      room.deck = shuffle(room.discard);
      room.discard = [];
      log(room, '🃏 牌堆抽完了，棄牌洗回牌堆');
      if (room.cats.length < MAX_CATS) {
        const spot = nearestEmpty(room);
        if (spot) {
          room.cats.push(spot);
          room.catsAdded++;
          log(room, '🐱 又有一隻巨貓降臨天空貓城！（現在共 ' + room.cats.length + ' 隻）');
        }
      }
    }
    player.hand.push(room.deck.pop());
  }
}
function alivePlayers(room) {
  return room.players.filter(p => !p.eliminated && housesOf(room, p.id) > 0);
}
function checkEliminations(room, actor) {
  for (const p of room.players) {
    if (!p.eliminated && room.phase === 'playing' && housesOf(room, p.id) === 0) {
      p.eliminated = true;
      room.discard.push(...p.hand);
      p.hand = [];
      log(room, '💨 ' + p.name + ' 的房子全部掉下天空島，出局了！');
    }
  }
  const alive = alivePlayers(room);
  if (room.phase === 'playing' && alive.length <= 1) {
    room.phase = 'finished';
    room.winners = alive.length === 1 ? [alive[0].id] : (actor ? [actor.id] : []);
    log(room, '🏆 ' + room.winners.map(id => playerName(room, id)).join('、') + ' 獲勝！');
    return true;
  }
  return false;
}
function beginTurn(room) {
  if (room.phase !== 'playing') return;
  const p = currentPlayer(room);
  room.cardsPlayed = 0;
  room.awaitingDiscard = false;
  drawCards(room, p, room.mode === 'calm' ? 1 : 2);
  log(room, '▶ ' + p.name + ' 的回合（手牌 ' + p.hand.length + ' 張）');
  scheduleAI(room);
}
function advanceTurn(room) {
  room.totalTurns++;
  if (room.phase !== 'playing') return;
  if (room.totalTurns >= MAX_TURNS) {
    const alive = alivePlayers(room);
    const max = Math.max(...alive.map(p => housesOf(room, p.id)));
    room.phase = 'finished';
    room.winners = alive.filter(p => housesOf(room, p.id) === max).map(p => p.id);
    log(room, '⏰ 已達 ' + MAX_TURNS + ' 回合，房子最多的 ' +
      room.winners.map(id => playerName(room, id)).join('、') + ' 獲勝！');
    return;
  }
  do { room.currentIdx = (room.currentIdx + 1) % room.players.length; }
  while (currentPlayer(room).eliminated || housesOf(room, currentPlayer(room).id) === 0);
  beginTurn(room);
}
function finishTurnIfNeeded(room, player) {
  if (room.phase !== 'playing') return;
  if (player.eliminated) { advanceTurn(room); return; }
  if (room.cardsPlayed >= MAX_PLAYS) {
    if (player.hand.length > HAND_LIMIT) { room.awaitingDiscard = true; scheduleAI(room); }
    else advanceTurn(room);
  }
}

// ---------- 出牌 ----------
function applyPlay(room, player, cardIndex, opts = {}) {
  if (room.phase !== 'playing') throw new GameError('現在不是出牌階段');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (room.awaitingDiscard) throw new GameError('請先棄牌到 ' + HAND_LIMIT + ' 張');
  if (room.cardsPlayed >= MAX_PLAYS) throw new GameError('這回合已經打出 ' + MAX_PLAYS + ' 張牌了');
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= player.hand.length) {
    throw new GameError('手牌編號不合法');
  }
  const card = player.hand[cardIndex];
  let events = [];
  if (card.kind === 'move') {
    const { catIndex, rotation } = opts;
    if (!Number.isInteger(catIndex) || !room.cats[catIndex]) throw new GameError('請選擇要移動的貓');
    if (![0,1,2,3].includes(rotation)) throw new GameError('方向不合法');
    const sim = simulateMove(room, catIndex, patternDirs(card.steps, rotation));
    if (!sim) throw new GameError('這條路線走不通（會出界、撞樹/貓，或房子推不動）');
    room.houses = sim.board.houses;
    room.cats = sim.board.cats;
    events.push(player.name + ' 用「' + card.name + '」移動了巨貓');
    for (const ownerId of sim.pushedOff) {
      events.push('🏠 ' + playerName(room, ownerId) + ' 的一棟房子被推下天空島！');
    }
  } else if (card.kind === 'teleport') {
    const { catIndex, target } = opts;
    if (!Number.isInteger(catIndex) || !room.cats[catIndex]) throw new GameError('請選擇要傳送的貓');
    if (!target || !isEmpty(room, target.x, target.y)) throw new GameError('傳送目的地必須是空格');
    room.cats[catIndex] = { x: target.x, y: target.y };
    events.push(player.name + ' 用傳送把巨貓送到了 (' + target.x + ',' + target.y + ')');
  } else if (card.kind === 'catnip') {
    const { catIndex } = opts;
    if (!Number.isInteger(catIndex) || !room.cats[catIndex]) throw new GameError('請選擇要引回中央的貓');
    const b = cloneBoard(room);
    b.cats.splice(catIndex, 1);
    const spot = isEmpty(b, CENTER.x, CENTER.y) ? {...CENTER} : nearestEmpty(b);
    if (!spot) throw new GameError('中央附近沒有空格');
    room.cats[catIndex] = spot;
    events.push(player.name + ' 用貓薄荷把巨貓引回中央附近');
  } else if (card.kind === 'swap') {
    const { target } = opts;
    if (!target || !target.houseA || !target.houseB) throw new GameError('請選擇要交換的兩棟房子');
    const a = houseAt(room, target.houseA.x, target.houseA.y);
    const b = houseAt(room, target.houseB.x, target.houseB.y);
    if (!a || !b || a === b) throw new GameError('要交換的房子不存在');
    [a.x, b.x] = [b.x, a.x];
    [a.y, b.y] = [b.y, a.y];
    events.push(player.name + ' 交換了 ' + playerName(room, a.ownerId) + ' 與 ' +
      playerName(room, b.ownerId) + ' 的一棟房子');
  } else {
    throw new GameError('不認得這張牌');
  }
  player.hand.splice(cardIndex, 1);
  room.discard.push(card);
  room.cardsPlayed++;
  for (const e of events) log(room, e);
  if (!checkEliminations(room, player)) finishTurnIfNeeded(room, player);
  return { ok: true };
}
function applyEndTurn(room, player, discardIndexes) {
  if (room.phase !== 'playing') throw new GameError('現在不是出牌階段');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  const excess = player.hand.length - HAND_LIMIT;
  const idx = Array.isArray(discardIndexes) ? discardIndexes : [];
  if (excess > 0) {
    if (idx.length !== excess) throw new GameError('手牌超過 ' + HAND_LIMIT + ' 張，請棄掉 ' + excess + ' 張');
    const uniq = new Set(idx);
    if (uniq.size !== idx.length || idx.some(i => !Number.isInteger(i) || i < 0 || i >= player.hand.length)) {
      throw new GameError('棄牌編號不合法');
    }
    const sorted = [...idx].sort((a,b) => b-a);
    for (const i of sorted) room.discard.push(player.hand.splice(i, 1)[0]);
    log(room, player.name + ' 棄了 ' + excess + ' 張牌');
  } else if (idx.length) {
    throw new GameError('手牌沒有超過上限，不需要棄牌');
  }
  room.awaitingDiscard = false;
  advanceTurn(room);
  return { ok: true };
}

// ---------- AI ----------
function boardScore(board, meId) {
  let score = 0;
  for (const h of board.houses) {
    const closeness = Math.max(0, 3 - edgeDist(h.x, h.y)); // 越靠邊越危險
    if (h.ownerId === meId) score += -120 - closeness * 12;
    else score += -100 + closeness * 10;
  }
  for (const cat of board.cats) {
    let nearestOpp = 99, nearestOwn = 99;
    for (const h of board.houses) {
      const d = Math.abs(h.x-cat.x) + Math.abs(h.y-cat.y);
      if (h.ownerId === meId) nearestOwn = Math.min(nearestOwn, d);
      else nearestOpp = Math.min(nearestOpp, d);
    }
    if (nearestOpp < 99) score += Math.max(0, 4 - nearestOpp) * 2;
    if (nearestOwn < 99) score -= Math.max(0, 3 - nearestOwn) * 1.5;
  }
  return score;
}
// 列出 AI 可考慮的出牌 (含模擬後分數變化)
function aiCandidates(room, ai) {
  const base = boardScore(room, ai.id);
  const out = [];
  ai.hand.forEach((card, cardIndex) => {
    if (card.kind === 'move') {
      for (const opt of legalMoveOptions(room, card)) {
        const sim = simulateMove(room, opt.catIndex, patternDirs(card.steps, opt.rotation));
        out.push({ cardIndex, opts: { catIndex: opt.catIndex, rotation: opt.rotation },
          delta: boardScore(sim.board, ai.id) - base });
      }
    } else if (card.kind === 'teleport') {
      room.cats.forEach((cat, catIndex) => {
        for (let y=0;y<SIZE;y++) for (let x=0;x<SIZE;x++) {
          if (!isEmpty(room, x, y)) continue;
          const b = cloneBoard(room);
          b.cats[catIndex] = {x,y};
          out.push({ cardIndex, opts: { catIndex, target:{x,y} }, delta: boardScore(b, ai.id) - base - 1 });
        }
      });
    } else if (card.kind === 'catnip') {
      room.cats.forEach((cat, catIndex) => {
        const b = cloneBoard(room);
        b.cats.splice(catIndex, 1);
        const spot = isEmpty(b, CENTER.x, CENTER.y) ? {...CENTER} : nearestEmpty(b);
        if (!spot) return;
        b.cats.splice(catIndex, 0, spot);
        out.push({ cardIndex, opts: { catIndex }, delta: boardScore(b, ai.id) - base - 1 });
      });
    } else if (card.kind === 'swap') {
      const mine = room.houses.filter(h => h.ownerId === ai.id);
      const theirs = room.houses.filter(h => h.ownerId !== ai.id);
      for (const a of mine) for (const bHouse of theirs) {
        const b = cloneBoard(room);
        const ha = houseAt(b, a.x, a.y), hb = houseAt(b, bHouse.x, bHouse.y);
        [ha.x, hb.x] = [hb.x, ha.x];
        [ha.y, hb.y] = [hb.y, ha.y];
        out.push({ cardIndex, opts: { target: { houseA:{x:a.x,y:a.y}, houseB:{x:bHouse.x,y:bHouse.y} } },
          delta: boardScore(b, ai.id) - base - 1 });
      }
    }
  });
  return out;
}
function aiDiscardIndexes(room, ai, count) {
  // 棄掉最沒用的牌: 以該牌最佳出牌收益低者優先
  const best = ai.hand.map((card, i) => {
    const cands = aiCandidates(room, ai).filter(c => c.cardIndex === i);
    return { i, value: cands.length ? Math.max(...cands.map(c => c.delta)) : -50 };
  });
  best.sort((a,b) => a.value - b.value);
  return best.slice(0, count).map(b => b.i);
}
function aiSetupPlace(room, ai) {
  const kind = room.phase === 'setupHouses' ? 'house' : 'tree';
  const valid = setupValidSquares(room, kind);
  if (!valid.length) return;
  let best = valid[0], bestScore = -Infinity;
  for (const s of valid) {
    let score = Math.random() * 2;
    const dCenter = Math.abs(s.x-CENTER.x) + Math.abs(s.y-CENTER.y);
    if (kind === 'house') {
      score += dCenter * 1.2;                       // 離中央遠一點
      score -= Math.max(0, 2 - edgeDist(s.x,s.y)) * 6; // 不要太靠邊
      for (const h of room.houses) {
        const d = Math.abs(h.x-s.x) + Math.abs(h.y-s.y);
        if (h.ownerId === ai.id) score += Math.min(d, 4) * 1.5; // 自己的分散
        else if (d <= 1) score -= 4;                // 避開貼著對手
      }
    } else {
      // 樹: 擋在中央與自己房子之間 / 貼著自己房子保護
      for (const h of room.houses) {
        const d = Math.abs(h.x-s.x) + Math.abs(h.y-s.y);
        if (d === 1) score += h.ownerId === ai.id ? 8 : -3;
        if (h.ownerId === ai.id && dCenter < Math.abs(h.x-CENTER.x) + Math.abs(h.y-CENTER.y) && d <= 2) score += 4;
      }
      score -= dCenter * 0.3;
    }
    if (score > bestScore) { bestScore = score; best = s; }
  }
  applyPlace(room, ai, best.x, best.y);
}
function aiTurnStep(room) {
  const ai = currentPlayer(room);
  if (!ai || !ai.isAI) return;
  if (room.phase === 'setupHouses' || room.phase === 'setupTrees') { aiSetupPlace(room, ai); return; }
  if (room.phase !== 'playing') return;
  if (room.awaitingDiscard) {
    applyEndTurn(room, ai, aiDiscardIndexes(room, ai, ai.hand.length - HAND_LIMIT));
    return;
  }
  const cands = aiCandidates(room, ai).sort((a,b) => b.delta - a.delta);
  const best = cands[0];
  // 有收益就出; 第一張牌即使小虧也出 (推進牌堆/貓咪), 之後只出有收益的
  const threshold = room.cardsPlayed === 0 ? -25 : 0.5;
  if (best && best.delta > threshold && room.cardsPlayed < MAX_PLAYS) {
    applyPlay(room, ai, best.cardIndex, best.opts);
    if (room.phase === 'playing' && currentPlayer(room).id === ai.id) scheduleAI(room);
  } else {
    const excess = ai.hand.length - HAND_LIMIT;
    applyEndTurn(room, ai, excess > 0 ? aiDiscardIndexes(room, ai, excess) : []);
  }
}
function scheduleAI(room) {
  const cur = currentPlayer(room);
  if (!cur || !cur.isAI || room.aiTimer) return;
  if (!['setupHouses','setupTrees','playing'].includes(room.phase)) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiTurnStep(room); }
    catch (e) {
      console.error('AI 行動失敗:', e.message);
      // 保底: 嘗試結束回合 / 隨機放置, 避免卡死
      try {
        const ai = currentPlayer(room);
        if (room.phase === 'playing' && ai && ai.isAI) {
          const excess = Math.max(0, ai.hand.length - HAND_LIMIT);
          applyEndTurn(room, ai, excess ? ai.hand.map((_,i)=>i).slice(0, excess) : []);
        } else if ((room.phase === 'setupHouses' || room.phase === 'setupTrees') && ai && ai.isAI) {
          const kind = room.phase === 'setupHouses' ? 'house' : 'tree';
          const v = setupValidSquares(room, kind)[0];
          if (v) applyPlace(room, ai, v.x, v.y);
        }
      } catch (e2) { console.error('AI 保底也失敗:', e2.message); }
    }
  }, Number(process.env.AI_DELAY) || 650);
}

// ---------- 狀態序列化 (手牌僅本人可見) ----------
function legalOptionsFor(room, player) {
  if (room.phase !== 'playing' || currentPlayer(room).id !== player.id ||
      room.awaitingDiscard || room.cardsPlayed >= MAX_PLAYS) {
    return player.hand.map(() => null);
  }
  return player.hand.map(card => {
    if (card.kind === 'move') return { type:'move', options: legalMoveOptions(room, card) };
    if (card.kind === 'teleport') {
      const targets = [];
      for (let y=0;y<SIZE;y++) for (let x=0;x<SIZE;x++) if (isEmpty(room,x,y)) targets.push({x,y});
      return { type:'teleport', cats: room.cats.map((c,i)=>i), targets };
    }
    if (card.kind === 'catnip') return { type:'catnip', cats: room.cats.map((c,i)=>i) };
    if (card.kind === 'swap') return { type:'swap', houses: room.houses.map(h => ({x:h.x,y:h.y,ownerId:h.ownerId})) };
    return null;
  });
}
function publicState(room, you) {
  const now = Date.now();
  const inSetup = room.phase === 'setupHouses' || room.phase === 'setupTrees';
  const state = {
    roomCode: room.code, phase: room.phase, mode: room.mode, hostId: room.hostId,
    size: SIZE, center: CENTER,
    houses: room.houses, trees: room.trees, cats: room.cats,
    deckCount: room.deck.length, discardCount: room.discard.length, deckTotal: DECK_TOTAL,
    cardsPlayed: room.cardsPlayed, maxPlays: MAX_PLAYS, handLimit: HAND_LIMIT,
    awaitingDiscard: room.awaitingDiscard, totalTurns: room.totalTurns, catsAdded: room.catsAdded,
    setupRemaining: room.setupRemaining,
    winners: room.winners,
    currentPlayerId: ['setupHouses','setupTrees','playing'].includes(room.phase) ? currentPlayer(room).id : null,
    players: room.players.map(p => ({
      id: p.id, name: p.name, color: p.color, isAI: p.isAI, isHost: p.id === room.hostId,
      online: p.isAI || (now - p.lastSeen < 10000),
      handCount: p.hand.length, housesCount: housesOf(room, p.id), eliminated: p.eliminated,
    })),
    log: room.log.slice(-20),
    you: null,
  };
  if (you) {
    const isCurrent = state.currentPlayerId === you.id;
    state.you = {
      playerId: you.id, isHost: you.id === room.hostId, isCurrent,
      hand: you.hand, eliminated: you.eliminated,
      legalOptions: legalOptionsFor(room, you),
      setupValid: inSetup && isCurrent
        ? setupValidSquares(room, room.phase === 'setupHouses' ? 'house' : 'tree') : [],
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
  return arr.length > (Number(process.env.RATE_LIMIT) || 2400);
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
    const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|mode|start|place|play|end-turn|rematch|state)$/);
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
        const p = newPlayer(cleanNickname(body.nickname), false, room.players.length);
        room.players.push(p);
        log(room, p.name + ' 加入了房間');
        return sendJson(res, 200, { playerId: p.id, token: p.token });
      }
      const player = authPlayer(room, body.token || '');
      if (action === 'ai') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
        if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
        const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 貓貓', true, room.players.length);
        room.players.push(ai);
        log(room, ai.name + ' 加入了房間');
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'mode') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以切換模式', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能切換模式');
        const mode = body.mode === 'calm' || body.mode === '冷靜' ? 'calm'
          : body.mode === 'rush' || body.mode === '暴衝' ? 'rush' : null;
        if (!mode) throw new GameError('模式不合法（calm 冷靜 / rush 暴衝）');
        room.mode = mode;
        log(room, '模式切換為' + (mode === 'calm' ? '冷靜模式（每回合抽 1 張）' : '暴衝模式（每回合抽 2 張）'));
        return sendJson(res, 200, { ok: true, mode });
      }
      if (action === 'start') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
        if (room.players.length < 2) throw new GameError('至少需要 2 位玩家（含 AI）才能開始');
        startMatch(room);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'place') {
        applyPlace(room, player, body.x, body.y);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'play') {
        applyPlay(room, player, body.cardIndex, {
          catIndex: body.catIndex, rotation: body.rotation, target: body.target,
        });
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'end-turn') {
        applyEndTurn(room, player, body.discardIndexes);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'rematch') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以重開遊戲', 403);
        if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
        room.phase = 'lobby';
        room.houses = []; room.trees = []; room.cats = [{...CENTER}];
        room.deck = []; room.discard = []; room.winners = null;
        room.totalTurns = 0; room.catsAdded = 0; room.cardsPlayed = 0; room.awaitingDiscard = false;
        for (const p of room.players) { p.hand = []; p.eliminated = false; }
        log(room, '房主重開了遊戲，回到大廳');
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

const PORT = Number(process.env.PORT) || 8789;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  server.listen(PORT, HOST, () => console.log('天空貓城線上對戰伺服器啟動: http://' + HOST + ':' + PORT));
}
module.exports = { server, rooms, newRoom, newPlayer, startMatch, applyPlace, applyPlay,
  applyEndTurn, buildDeck, simulateMove, legalMoveOptions, setupValidSquares,
  publicState, GameError, drawCards, DECK_TOTAL, HOUSES_PER, TREES_PER, patternDirs };
