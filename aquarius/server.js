// 水瓶座 Aquarius 線上多人卡牌遊戲（Node 零依賴）
// 面板幾何模型：每張牌的四邊各分兩段（N0/N1/E0/E1/S0/S1/W0/W1）。
// 面板以它佔據的邊段定義；相鄰牌在共享邊上段位對應（我的 E0 對鄰居 W0 等），
// 兩側面板同元素即相連。牌內面板依版型有內部相鄰關係（四格 2x2 邊相鄰等）。
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ELEMENTS = ['earth', 'air', 'fire', 'water', 'space'];
const EL_LABEL = { earth: '大地', air: '天空', fire: '火焰', water: '海洋', space: '宇宙', wild: '萬用' };
const ACTIONS = ['tradeGoals', 'rotateGoals', 'tradeHands', 'shuffleHands', 'moveCard', 'zapCard'];
const ACTION_LABEL = {
  tradeGoals: '交換目標', rotateGoals: '輪轉目標', tradeHands: '交換手牌',
  shuffleHands: '洗牌重發', moveCard: '移動一張', zapCard: '拿回一張',
};

// 面板版型：panels[i] = 該面板佔據的邊段；internal = 牌內面板相鄰對
const LAYOUTS = {
  single: { panels: [['N0','N1','E0','E1','S0','S1','W0','W1']], internal: [] },
  h2:  { panels: [['N0','N1','W0','E0'], ['S0','S1','W1','E1']], internal: [[0,1]] },
  v2:  { panels: [['W0','W1','N0','S0'], ['E0','E1','N1','S1']], internal: [[0,1]] },
  d2a: { panels: [['N0','N1','W0','W1'], ['S0','S1','E0','E1']], internal: [[0,1]] }, // 左上/右下三角
  d2b: { panels: [['N0','N1','E0','E1'], ['S0','S1','W0','W1']], internal: [[0,1]] }, // 右上/左下三角
  quad:{ panels: [['N0','W0'], ['N1','E0'], ['S0','W1'], ['S1','E1']], internal: [[0,1],[2,3],[0,2],[1,3]] },
};
// 順時針旋轉 90° 的邊段映射
const ROT1 = { N0:'E0', N1:'E1', E0:'S1', E1:'S0', S0:'W0', S1:'W1', W0:'N1', W1:'N0' };
function rotSeg(seg, rot) { let s = seg; for (let i = 0; i < rot; i++) s = ROT1[s]; return s; }
// 鄰居方向：[dx,dy,我的邊段,鄰居對應邊段]
const DIRS = [
  [1, 0, 'E0', 'W0'], [1, 0, 'E1', 'W1'],
  [-1, 0, 'W0', 'E0'], [-1, 0, 'W1', 'E1'],
  [0, 1, 'S0', 'N0'], [0, 1, 'S1', 'N1'],
  [0, -1, 'N0', 'S0'], [0, -1, 'N1', 'S1'],
];

let uidSeq = 1;
function buildDeck() {
  const deck = [];
  const mk = (kind, layout, panels, action) => ({ uid: 'c' + (uidSeq++), kind, layout: layout || null, panels: panels || [], action: action || null });
  for (const el of ELEMENTS) deck.push(mk('element', 'single', [el])); // 5 單格
  // 30 雙格：10 種元素配對 x 3 版型（橫/直/斜，斜向交替）
  const pairs = [];
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) pairs.push([ELEMENTS[i], ELEMENTS[j]]);
  pairs.forEach((p, idx) => {
    deck.push(mk('element', 'h2', p.slice()));
    deck.push(mk('element', 'v2', p.slice()));
    deck.push(mk('element', idx % 2 ? 'd2b' : 'd2a', p.slice()));
  });
  // 20 四格：缺一種元素 x 4 種旋轉排列
  for (let omit = 0; omit < 5; omit++) {
    const els = ELEMENTS.filter((_, i) => i !== omit);
    for (let r = 0; r < 4; r++) deck.push(mk('element', 'quad', els.map((_, i) => els[(i + r) % 4])));
  }
  for (const a of ACTIONS) for (let i = 0; i < 3; i++) deck.push(mk('action', null, [], a)); // 18 行動
  deck.push(mk('wild', 'single', ['wild'])); // 1 萬用
  return deck; // 74
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// 某張已放置牌的面板節點：[{key, el, segs:Set}]
function panelNodes(entry) {
  const tpl = LAYOUTS[entry.card.layout];
  return entry.card.panels.map((el, i) => ({
    key: entry.card.uid + ':' + i, uid: entry.card.uid, idx: i, el,
    segs: new Set(tpl.panels[i].map(s => rotSeg(s, entry.rot))),
  }));
}
// 版面所有面板相鄰邊（牌內 + 跨牌段位對應），回傳 [keyA, keyB] 陣列與節點表
function panelGraph(layout) {
  const nodes = new Map();
  const byPos = new Map();
  for (const e of layout) { byPos.set(e.x + ',' + e.y, e); for (const n of panelNodes(e)) nodes.set(n.key, n); }
  const edges = [];
  for (const e of layout) {
    const tpl = LAYOUTS[e.card.layout];
    for (const [a, b] of tpl.internal) edges.push([e.card.uid + ':' + a, e.card.uid + ':' + b]);
    const mine = panelNodes(e);
    for (const [dx, dy, mySeg, nbSeg] of DIRS) {
      const nb = byPos.get((e.x + dx) + ',' + (e.y + dy));
      if (!nb) continue;
      const myPanel = mine.find(n => n.segs.has(mySeg));
      const nbPanel = panelNodes(nb).find(n => n.segs.has(nbSeg));
      if (myPanel && nbPanel) edges.push([myPanel.key, nbPanel.key]);
    }
  }
  return { nodes, edges };
}
// 每種元素的最大連通面板群（萬用面板算入任一元素並可橋接）
function groupSizes(layout) {
  const { nodes, edges } = panelGraph(layout);
  const adj = new Map();
  for (const k of nodes.keys()) adj.set(k, []);
  for (const [a, b] of edges) { adj.get(a).push(b); adj.get(b).push(a); }
  const result = {};
  for (const el of ELEMENTS) {
    const seen = new Set(); let best = 0;
    for (const n of nodes.values()) {
      if ((n.el !== el && n.el !== 'wild') || seen.has(n.key)) continue;
      let size = 0; const stack = [n.key]; seen.add(n.key);
      while (stack.length) {
        const k = stack.pop(); size++;
        for (const m of adj.get(k)) {
          const mn = nodes.get(m);
          if (!seen.has(m) && (mn.el === el || mn.el === 'wild')) { seen.add(m); stack.push(m); }
        }
      }
      best = Math.max(best, size);
    }
    result[el] = best;
  }
  return result;
}
function emptyAdjacentCells(layout) {
  const occ = new Set(layout.map(e => e.x + ',' + e.y));
  const cells = new Map();
  for (const e of layout) for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const x = e.x + dx, y = e.y + dy;
    if (!occ.has(x + ',' + y)) cells.set(x + ',' + y, { x, y });
  }
  return [...cells.values()];
}
// 把 card 放在 (x,y,rot) 產生的同元素面板相鄰對數（去重面板對）；萬用回傳 1（合法、無獎勵）
function matchCount(layout, card, x, y, rot) {
  if (card.kind === 'wild') return layout.some(e => Math.abs(e.x - x) + Math.abs(e.y - y) === 1) ? 1 : 0;
  const byPos = new Map(layout.map(e => [e.x + ',' + e.y, e]));
  const mine = panelNodes({ card, x, y, rot });
  const pairs = new Set();
  for (const [dx, dy, mySeg, nbSeg] of DIRS) {
    const nb = byPos.get((x + dx) + ',' + (y + dy));
    if (!nb) continue;
    const mp = mine.find(n => n.segs.has(mySeg));
    const np = panelNodes(nb).find(n => n.segs.has(nbSeg));
    if (mp && np && (mp.el === np.el || np.el === 'wild')) pairs.add(mp.idx + '|' + np.key);
  }
  return pairs.size;
}
function rotSignature(card, rot) {
  return panelNodes({ card, x: 0, y: 0, rot }).map(n => n.el + ':' + [...n.segs].sort().join('')).join(';');
}
// 一張牌所有合法放置：[{x,y,rot,matches}]
function legalPlacements(layout, card) {
  const out = [];
  for (const cell of emptyAdjacentCells(layout)) {
    const seenSig = new Set();
    for (let rot = 0; rot < 4; rot++) {
      const sig = rotSignature(card, rot);
      if (seenSig.has(sig)) continue;
      seenSig.add(sig);
      const m = matchCount(layout, card, cell.x, cell.y, rot);
      if (m >= 1) out.push({ x: cell.x, y: cell.y, rot, matches: card.kind === 'wild' ? 1 : m });
    }
  }
  return out;
}
function layoutConnected(layout) {
  if (layout.length <= 1) return true;
  const occ = new Set(layout.map(e => e.x + ',' + e.y));
  const seen = new Set([layout[0].x + ',' + layout[0].y]);
  const stack = [layout[0]];
  while (stack.length) {
    const e = stack.pop();
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const k = (e.x + dx) + ',' + (e.y + dy);
      if (occ.has(k) && !seen.has(k)) { seen.add(k); stack.push({ x: e.x + dx, y: e.y + dy }); }
    }
  }
  return seen.size === layout.length;
}

// ---------- 房間與遊戲流程 ----------
const rooms = new Map();
const AI_NAMES = ['AI 小水瓶', 'AI 星塵', 'AI 浪花', 'AI 火苗'];
const AI_DELAY = parseInt(process.env.AQUARIUS_AI_DELAY_MS || '900', 10);
class GameError extends Error { constructor(msg, code) { super(msg); this.code = code || 400; } }

function log(room, text) { room.log.push(text); if (room.log.length > 30) room.log.shift(); }
function cur(room) { return room.players[room.turnIdx]; }
function drawCards(room, player, n) {
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    if (!room.deck.length && room.discard.length) { room.deck = shuffle(room.discard); room.discard = []; log(room, '牌堆抽完，棄牌洗回牌堆'); }
    if (!room.deck.length) break;
    player.hand.push(room.deck.pop()); drawn++;
  }
  return drawn;
}
function startRound(room) {
  const deck = shuffle(buildDeck());
  // 中央起始牌：一張元素牌
  let startIdx = deck.findIndex(c => c.kind === 'element');
  const startCard = deck.splice(startIdx, 1)[0];
  room.layout = [{ card: startCard, x: 0, y: 0, rot: 0 }];
  room.deck = deck; room.discard = [];
  const goals = shuffle(ELEMENTS.slice());
  room.players.forEach((p, i) => { p.goal = goals[i]; p.hand = []; });
  room.unusedGoals = goals.slice(room.players.length);
  for (let k = 0; k < 3; k++) for (const p of room.players) p.hand.push(room.deck.pop());
  room.turnIdx = (room.round - 1) % room.players.length;
  room.pendingMove = null; room.winners = null; room.phase = 'playing';
  log(room, '第 ' + room.round + ' 局開始！' + cur(room).name + ' 先出，中央是' + startCard.panels.map(e => EL_LABEL[e]).join('／'));
  beginTurn(room);
}
function beginTurn(room) {
  const p = cur(room);
  const drawn = drawCards(room, p, 1);
  if (!drawn && !p.hand.length) return endRoundByGroups(room);
  room.turnCount++;
  if (room.turnCount > 800) return endRoundByGroups(room);
  maybeAI(room);
}
function goalGroup(room, p) { return groupSizes(room.layout)[p.goal] || 0; }
function checkWin(room) {
  // 先查目前玩家，再依序查其他人
  const order = room.players.map((_, i) => room.players[(room.turnIdx + i) % room.players.length]);
  const sizes = groupSizes(room.layout);
  for (const p of order) if ((sizes[p.goal] || 0) >= 7) { finishRound(room, [p]); return true; }
  return false;
}
function finishRound(room, winners) {
  room.winners = winners.map(p => p.id);
  for (const p of room.players) {
    const pts = winners.includes(p) ? 5 : Math.min(4, goalGroup(room, p));
    p.score += pts; p.lastRoundPts = pts;
  }
  room.phase = room.round >= 3 ? 'matchEnd' : 'roundEnd';
  log(room, '🏆 ' + winners.map(p => p.name).join('、') + ' 連成 7 格' + winners.map(p => EL_LABEL[p.goal]).join('、') + '，贏得第 ' + room.round + ' 局！');
}
function endRoundByGroups(room) {
  const sizes = room.players.map(p => goalGroup(room, p));
  const max = Math.max(...sizes);
  finishRound(room, room.players.filter((_, i) => sizes[i] === max));
  log(room, '牌抽完了，以目標群最大者獲勝');
}
function endTurn(room) {
  if (room.phase !== 'playing') return;
  room.pendingMove = null;
  room.turnIdx = (room.turnIdx + 1) % room.players.length;
  beginTurn(room);
}
function afterPlay(room) { if (!checkWin(room)) endTurn(room); }

function playElement(room, player, cardUid, x, y, rot) {
  const idx = player.hand.findIndex(c => c.uid === cardUid);
  if (idx < 0) throw new GameError('你沒有這張牌');
  const card = player.hand[idx];
  if (card.kind === 'action') throw new GameError('這是行動牌');
  if (room.layout.some(e => e.x === x && e.y === y)) throw new GameError('那格已經有牌了');
  const m = matchCount(room.layout, card, x, y, rot);
  if (m < 1) throw new GameError('至少要有一格面板與相鄰同元素相接');
  player.hand.splice(idx, 1);
  room.layout.push({ card, x, y, rot });
  log(room, player.name + ' 放下' + (card.kind === 'wild' ? '萬用牌' : card.panels.map(e => EL_LABEL[e]).join('／') + '牌') + (m >= 2 && card.kind !== 'wild' ? '，接上 ' + m + ' 處，獎勵抽 ' + (m - 1) + ' 張' : ''));
  if (card.kind !== 'wild' && m >= 2) drawCards(room, player, m - 1);
  afterPlay(room);
}
function discardCard(room, player, cardUid) {
  const idx = player.hand.findIndex(c => c.uid === cardUid);
  if (idx < 0) throw new GameError('你沒有這張牌');
  const hasLegal = player.hand.some(c => c.kind !== 'action' && legalPlacements(room.layout, c).length);
  if (hasLegal) throw new GameError('你還有合法的放置位置，不能棄牌');
  const [card] = player.hand.splice(idx, 1);
  room.discard.push(card);
  log(room, player.name + ' 無處可放，棄掉一張牌');
  afterPlay(room);
}
function removeActionCard(room, player, cardUid, expect) {
  const idx = player.hand.findIndex(c => c.uid === cardUid);
  if (idx < 0) throw new GameError('你沒有這張牌');
  const card = player.hand[idx];
  if (card.kind !== 'action' || (expect && card.action !== expect)) throw new GameError('行動牌種類不符');
  player.hand.splice(idx, 1);
  room.discard.push(card);
  return card;
}
function playAction(room, player, cardUid, opts) {
  opts = opts || {};
  const card = player.hand.find(c => c.uid === cardUid);
  if (!card || card.kind !== 'action') throw new GameError('這不是行動牌');
  const type = card.action;
  if (type === 'tradeGoals') {
    if (opts.targetPlayerId === 'unused') {
      if (!room.unusedGoals.length) throw new GameError('沒有未使用的目標牌');
      removeActionCard(room, player, cardUid, type);
      const old = player.goal; player.goal = room.unusedGoals.shift(); room.unusedGoals.push(old);
      log(room, player.name + ' 用「交換目標」換了一張未使用的目標牌');
    } else {
      const t = room.players.find(p => p.id === opts.targetPlayerId);
      if (!t || t === player) throw new GameError('請選擇其他玩家');
      removeActionCard(room, player, cardUid, type);
      [player.goal, t.goal] = [t.goal, player.goal];
      log(room, player.name + ' 用「交換目標」與 ' + t.name + ' 交換目標牌');
    }
  } else if (type === 'rotateGoals') {
    const dir = opts.direction === 'right' ? -1 : 1;
    removeActionCard(room, player, cardUid, type);
    const goals = room.players.map(p => p.goal);
    room.players.forEach((p, i) => { p.goal = goals[(i - dir + room.players.length) % room.players.length]; });
    log(room, player.name + ' 用「輪轉目標」，所有人目標牌往' + (dir === 1 ? '下一位' : '上一位') + '傳');
  } else if (type === 'tradeHands') {
    const t = room.players.find(p => p.id === opts.targetPlayerId);
    if (!t || t === player) throw new GameError('請選擇其他玩家');
    removeActionCard(room, player, cardUid, type);
    [player.hand, t.hand] = [t.hand, player.hand];
    log(room, player.name + ' 用「交換手牌」與 ' + t.name + ' 交換手牌');
  } else if (type === 'shuffleHands') {
    removeActionCard(room, player, cardUid, type);
    const all = shuffle(room.players.flatMap(p => p.hand));
    room.players.forEach(p => { p.hand = []; });
    let i = room.turnIdx;
    while (all.length) { room.players[i % room.players.length].hand.push(all.pop()); i++; }
    log(room, player.name + ' 用「洗牌重發」，所有手牌洗勻重發');
  } else if (type === 'zapCard') {
    const li = room.layout.findIndex(e => e.card.uid === opts.targetUid);
    if (li < 0) throw new GameError('請選擇版面上的牌');
    if (room.layout.length <= 1) throw new GameError('版面只剩一張牌，不能拿走');
    const rest = room.layout.filter((_, i) => i !== li);
    if (!layoutConnected(rest)) throw new GameError('拿走這張會讓版面斷開');
    removeActionCard(room, player, cardUid, type);
    const [taken] = room.layout.splice(li, 1);
    player.hand.push(taken.card);
    log(room, player.name + ' 用「拿回一張」把版面一張牌收回手牌');
  } else if (type === 'moveCard') {
    // 第一步：選要移動的牌，進入 pending（尚未消耗行動牌）
    const entry = room.layout.find(e => e.card.uid === opts.targetUid);
    if (!entry) throw new GameError('請選擇版面上的牌');
    if (room.layout.length <= 1) throw new GameError('版面只剩一張牌，不能移動');
    const rest = room.layout.filter(e => e !== entry);
    if (!layoutConnected(rest)) throw new GameError('移走這張會讓版面斷開');
    room.pendingMove = { actionUid: cardUid, moveUid: opts.targetUid };
    log(room, player.name + ' 準備用「移動一張」');
    return; // 等待 move-dest
  }
  afterPlay(room);
}
function moveDest(room, player, x, y, rot) {
  if (!room.pendingMove) throw new GameError('沒有進行中的移動');
  const entry = room.layout.find(e => e.card.uid === room.pendingMove.moveUid);
  if (!entry) throw new GameError('要移動的牌不存在');
  const rest = room.layout.filter(e => e !== entry);
  if (rest.some(e => e.x === x && e.y === y)) throw new GameError('那格已經有牌了');
  if (matchCount(rest, entry.card, x, y, rot) < 1) throw new GameError('新位置至少要接上一格同元素');
  removeActionCard(room, player, room.pendingMove.actionUid, 'moveCard');
  entry.x = x; entry.y = y; entry.rot = rot;
  room.pendingMove = null;
  log(room, player.name + ' 用「移動一張」調整了版面');
  afterPlay(room);
}
function legalMoveDests(room) {
  if (!room.pendingMove) return [];
  const entry = room.layout.find(e => e.card.uid === room.pendingMove.moveUid);
  if (!entry) return [];
  const rest = room.layout.filter(e => e !== entry);
  return legalPlacements(rest, entry.card);
}

// ---------- AI ----------
function maybeAI(room) {
  if (room.phase !== 'playing' || room.aiScheduled) return;
  const p = cur(room);
  if (!p || !p.isAI) return;
  room.aiScheduled = true;
  setTimeout(() => {
    room.aiScheduled = false;
    if (room.phase !== 'playing' || cur(room) !== p) return;
    try { aiTakeTurn(room, p); } catch (e) { try { endTurn(room); } catch (_) {} }
  }, AI_DELAY + Math.random() * 500);
}
function aiTakeTurn(room, p) {
  const sizes = groupSizes(room.layout);
  const mySize = sizes[p.goal] || 0;
  const maxOther = Math.max(0, ...ELEMENTS.filter(e => e !== p.goal).map(e => sizes[e]));
  // 行動牌決策
  const actionCard = a => p.hand.find(c => c.kind === 'action' && c.action === a);
  // 拿回一張：拆接近 7 的非自己元素群
  let card;
  if ((card = actionCard('zapCard')) && maxOther >= 6) {
    const targetEl = ELEMENTS.find(e => e !== p.goal && sizes[e] >= 6);
    const cand = room.layout.filter(e => e.card.panels.includes(targetEl) &&
      room.layout.length > 1 && layoutConnected(room.layout.filter(x => x !== e)));
    if (cand.length) return playAction(room, p, card.uid, { targetUid: cand[0].card.uid });
  }
  // 交換/輪轉目標：自己群小、別的元素群大
  if (mySize <= 2 && maxOther >= 5) {
    if ((card = actionCard('tradeGoals'))) {
      const t = room.players.find(x => x !== p);
      return playAction(room, p, card.uid, { targetPlayerId: room.unusedGoals.length && Math.random() < 0.5 ? 'unused' : t.id });
    }
    if ((card = actionCard('rotateGoals'))) return playAction(room, p, card.uid, { direction: Math.random() < 0.5 ? 'left' : 'right' });
  }
  // 評估所有合法放置
  let best = null;
  for (const c of p.hand) {
    if (c.kind === 'action') continue;
    for (const mv of legalPlacements(room.layout, c)) {
      const trial = room.layout.concat([{ card: c, x: mv.x, y: mv.y, rot: mv.rot }]);
      const s2 = groupSizes(trial);
      let score = (s2[p.goal] - mySize) * 10 + (mv.matches - 1) * 2 + Math.random() * 1.5;
      for (const e of ELEMENTS) if (e !== p.goal && s2[e] > sizes[e] && s2[e] >= 5) score -= (s2[e] - sizes[e]) * 6; // 別幫別人衝到 7
      if (s2[p.goal] >= 7) score += 1000;
      if (!best || score > best.score) best = { score, card: c, mv };
    }
  }
  if (best && (best.score > -4 || !actionCard('tradeHands'))) {
    return playElement(room, p, best.card.uid, best.mv.x, best.mv.y, best.mv.rot);
  }
  if ((card = actionCard('tradeHands'))) {
    const t = room.players.filter(x => x !== p).sort((a, b) => b.hand.length - a.hand.length)[0];
    return playAction(room, p, card.uid, { targetPlayerId: t.id });
  }
  if ((card = actionCard('shuffleHands'))) return playAction(room, p, card.uid, {});
  if (best) return playElement(room, p, best.card.uid, best.mv.x, best.mv.y, best.mv.rot);
  // 無合法放置：棄一張（優先棄行動牌以外的無用牌，否則任意）
  const discard = p.hand.find(c => c.kind === 'element') || p.hand[0];
  if (discard) return discardCard(room, p, discard.uid);
  endTurn(room);
}

// ---------- 狀態序列化 ----------
function pubCard(c) { return { uid: c.uid, kind: c.kind, layout: c.layout, panels: c.panels, action: c.action }; }
function publicState(room, me) {
  const sizes = room.layout ? groupSizes(room.layout) : {};
  const isMyTurn = room.phase === 'playing' && cur(room) === me;
  const legal = {};
  if (isMyTurn && !room.pendingMove) {
    for (const c of me.hand) if (c.kind !== 'action') legal[c.uid] = legalPlacements(room.layout, c);
  }
  return {
    roomCode: room.code, phase: room.phase, round: room.round,
    hostId: room.hostId, myId: me.id,
    turnPlayerId: room.phase === 'playing' ? cur(room).id : null,
    layout: (room.layout || []).map(e => ({ card: pubCard(e.card), x: e.x, y: e.y, rot: e.rot })),
    deckCount: room.deck ? room.deck.length : 0,
    discardCount: room.discard ? room.discard.length : 0,
    groupSizes: sizes,
    myGoal: me.goal || null,
    myGoalSize: me.goal ? (sizes[me.goal] || 0) : 0,
    myHand: me.hand.map(pubCard),
    legalPlacements: legal,
    canDiscard: isMyTurn && !Object.values(legal).some(a => a.length),
    pendingMove: room.pendingMove && isMyTurn ? { moveUid: room.pendingMove.moveUid, dests: legalMoveDests(room) } : null,
    unusedGoalCount: room.unusedGoals ? room.unusedGoals.length : 0,
    winners: room.winners,
    players: room.players.map(p => ({
      id: p.id, name: p.name, isAI: p.isAI, handCount: p.hand.length,
      score: p.score, lastRoundPts: p.lastRoundPts || 0,
      goal: room.phase === 'roundEnd' || room.phase === 'matchEnd' ? p.goal : (p === me ? p.goal : null),
    })),
    log: room.log.slice(-20),
  };
}

// ---------- HTTP ----------
function newRoom(hostName) {
  let code;
  do { code = Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join(''); } while (rooms.has(code));
  const room = {
    code, phase: 'lobby', round: 1, turnIdx: 0, turnCount: 0,
    players: [], layout: [], deck: [], discard: [], unusedGoals: [],
    pendingMove: null, winners: null, log: [], lastActive: Date.now(), aiScheduled: false,
  };
  const host = addPlayer(room, hostName, false);
  room.hostId = host.id;
  rooms.set(code, room);
  return { room, host };
}
function addPlayer(room, name, isAI) {
  const p = {
    id: crypto.randomBytes(4).toString('hex'),
    token: crypto.randomBytes(8).toString('hex'),
    name: String(name || '玩家').slice(0, 12), isAI: !!isAI,
    hand: [], goal: null, score: 0, lastRoundPts: 0, lastSeen: Date.now(),
  };
  room.players.push(p);
  return p;
}
setInterval(() => { const now = Date.now(); for (const [k, r] of rooms) if (now - r.lastActive > 2 * 3600e3) rooms.delete(k); }, 600e3).unref();

function createHandler() {
  const clientHtml = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
  const hits = new Map();
  return async (req, res) => {
    const send = (code, obj, type) => {
      const body = type ? obj : JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8' });
      res.end(body);
    };
    try {
      const ip = clientIp(req) || '?';
      const now = Date.now();
      const h = (hits.get(ip) || []).filter(t => now - t < 60000);
      h.push(now); hits.set(ip, h);
      if (h.length > 2400) return send(429, { error: '太頻繁了' });
      const url = new URL(req.url, 'http://localhost');
      const seg = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && seg.length === 0) return send(200, clientHtml, 'text/html; charset=utf-8');
      if (seg[0] !== 'api') return send(404, { error: 'not found' });
      let body = {};
      if (req.method === 'POST') {
        const chunks = []; let size = 0;
        for await (const ch of req) { size += ch.length; if (size > 16384) return send(413, { error: 'body too large' }); chunks.push(ch); }
        try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return send(400, { error: 'bad json' }); }
      }
      if (req.method === 'POST' && seg.length === 2 && seg[1] === 'rooms') {
        const { room, host } = newRoom(body.nickname);
        return send(200, { roomCode: room.code, playerId: host.id, token: host.token });
      }
      const room = rooms.get(seg[2]);
      if (!room) return send(404, { error: '房間不存在' });
      room.lastActive = Date.now();
      const me = room.players.find(p => p.token === (body.token || url.searchParams.get('token')));
      if (req.method === 'POST' && seg[3] === 'join') {
        // 暱稱回收: 同名真人玩家離線逾 30 秒時, 用原暱稱重新加入即可回到座位
        const reclaimName = String(body.nickname || '玩家').slice(0, 12);
        const reclaim = room.players.find(p => !p.isAI && p.name === reclaimName && (!p.lastSeen || Date.now() - p.lastSeen > 30000));
        if (reclaim) {
          reclaim.lastSeen = Date.now();
          log(room, reclaim.name + ' 重新連線回到座位');
          return send(200, { roomCode: room.code, playerId: reclaim.id, token: reclaim.token, rejoined: true });
        }
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始');
        if (room.players.length >= 5) throw new GameError('房間已滿（最多 5 人）');
        const p = addPlayer(room, body.nickname, false);
        log(room, p.name + ' 加入房間');
        return send(200, { roomCode: room.code, playerId: p.id, token: p.token });
      }
      if (!me) return send(403, { error: '身分驗證失敗' });
      me.lastSeen = Date.now();
      if (req.method === 'GET' && seg[3] === 'state') return send(200, publicState(room, me));
      const hostOnly = () => { if (me.id !== room.hostId) throw new GameError('只有房主可以這樣做', 403); };
      const myTurn = () => {
        if (room.phase !== 'playing') throw new GameError('現在不能出牌');
        if (cur(room) !== me) throw new GameError('還沒輪到你', 403);
      };
      switch (seg[3]) {
        case 'ai': {
          hostOnly();
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始');
          if (room.players.length >= 5) throw new GameError('房間已滿（最多 5 人）');
          const p = addPlayer(room, AI_NAMES[room.players.filter(x => x.isAI).length % AI_NAMES.length], true);
          log(room, p.name + ' 加入房間');
          break;
        }
        case 'start': {
          hostOnly();
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始');
          while (room.players.length < 2) addPlayer(room, AI_NAMES[room.players.filter(x => x.isAI).length % AI_NAMES.length], true);
          room.round = 1; room.turnCount = 0;
          room.players.forEach(p => { p.score = 0; });
          startRound(room);
          break;
        }
        case 'next-round': {
          hostOnly();
          if (room.phase !== 'roundEnd') throw new GameError('現在不能進入下一局');
          room.round++; startRound(room);
          break;
        }
        case 'rematch': {
          hostOnly();
          room.phase = 'lobby'; room.winners = null; room.layout = [];
          room.players.forEach(p => { p.score = 0; p.hand = []; p.goal = null; });
          log(room, '回到大廳，準備再來一場');
          break;
        }
        case 'play': myTurn(); playElement(room, me, body.cardUid, body.x | 0, body.y | 0, ((body.rot | 0) % 4 + 4) % 4); break;
        case 'action': myTurn(); playAction(room, me, body.cardUid, body); break;
        case 'move-dest': myTurn(); moveDest(room, me, body.x | 0, body.y | 0, ((body.rot | 0) % 4 + 4) % 4); break;
        case 'cancel-pending': myTurn(); room.pendingMove = null; break;
        case 'discard': myTurn(); discardCard(room, me, body.cardUid); break;
        default: return send(404, { error: 'not found' });
      }
      return send(200, publicState(room, me));
    } catch (e) {
      return send(e.code || 500, { error: e.message || '伺服器錯誤' });
    }
  };
}
if (require.main === module) {
  const PORT = process.env.PORT || 8791;
  const HOST = (process.env.RENDER || process.env.HOST) ? '0.0.0.0' : '127.0.0.1';
  http.createServer(createHandler()).listen(PORT, HOST, () => console.log('水瓶座伺服器 http://' + HOST + ':' + PORT));
}
module.exports = {
  createHandler,
  _internals: { buildDeck, groupSizes, legalPlacements, matchCount, layoutConnected, ELEMENTS, ACTIONS, rooms, newRoom, addPlayer, startRound, playAction, playElement, discardCard, publicState },
};
