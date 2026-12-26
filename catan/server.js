'use strict';
/* 卡坦島 Catan-inspired — zero-dependency Node server.
   Exports createHandler() (req.url pre-stripped of mount prefix);
   direct run listens on PORT (default 8790). */
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CLIENT_HTML = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
const AI_DELAY = () => {
  const v = parseInt(process.env.AI_DELAY_MS || '800', 10);
  return Number.isFinite(v) && v >= 0 ? v : 800;
};

const RES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
const RES_LABEL = { wood: '木材', brick: '磚頭', sheep: '羊毛', wheat: '小麥', ore: '礦石' };
const TERRAIN_RES = { forest: 'wood', hills: 'brick', pasture: 'sheep', fields: 'wheat', mountains: 'ore', desert: null };
const COSTS = {
  road: { wood: 1, brick: 1 },
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 },
  city: { wheat: 2, ore: 3 },
  dev: { sheep: 1, wheat: 1, ore: 1 },
};
const LIMITS = { road: 15, settlement: 5, city: 4 };
const DEV_LABEL = { knight: '騎士', vp: '勝利點', roadBuilding: '道路建設', yearOfPlenty: '豐收之年', monopoly: '壟斷' };
const COLORS = ['#d9261c', '#1d6fd1', '#f28c13', '#7b2dbe'];
const AI_NAMES = ['AI 拓荒者', 'AI 領主', 'AI 商人', 'AI 探險家'];

class GameError extends Error {}
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const emptyRes = () => ({ wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 });
const totalRes = r => RES.reduce((s, k) => s + r[k], 0);
const pips = n => 6 - Math.abs(7 - n);

/* ---------------- board geometry ---------------- */
function genBoard() {
  const coords = [];
  for (let q = -2; q <= 2; q++) for (let r = -2; r <= 2; r++) {
    const s = -q - r; if (Math.abs(s) <= 2) coords.push([q, r]);
  }
  // desert always sits in the exact center hex (0,0); other terrains shuffle around it
  const centerIdx = coords.findIndex(([q, r]) => q === 0 && r === 0);
  const others = shuffle(['forest','forest','forest','forest','pasture','pasture','pasture','pasture',
    'fields','fields','fields','fields','hills','hills','hills','mountains','mountains','mountains']);
  const terrains = coords.map((_, i) => i === centerIdx ? 'desert' : others.pop());
  const tokensPool = [2,3,3,4,4,5,5,6,6,8,8,9,9,10,10,11,11,12];
  const adj = (a, b) => { const dq = a[0]-b[0], dr = a[1]-b[1]; return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq+dr)) === 1; };
  let hexes;
  for (let attempt = 0; attempt < 500; attempt++) {
    const toks = shuffle([...tokensPool]);
    let ti = 0;
    hexes = coords.map(([q, r], i) => ({
      id: i, q, r, terrain: terrains[i],
      cx: Math.sqrt(3) * (q + r / 2), cy: 1.5 * r,
      number: terrains[i] === 'desert' ? null : toks[ti++],
    }));
    let ok = true;
    for (const a of hexes) for (const b of hexes)
      if (a.id < b.id && adj([a.q,a.r],[b.q,b.r]) && [6,8].includes(a.number) && [6,8].includes(b.number)) ok = false;
    if (ok) break;
  }
  const vMap = new Map(), eMap = new Map();
  const vertices = [], edges = [];
  // exact lattice keys: x is a multiple of sqrt(3)/2, y a multiple of 1/2
  const vKey = (x, y) => Math.round(2 * x / Math.sqrt(3)) + ',' + Math.round(2 * y);
  for (const h of hexes) {
    h.vertices = []; h.edges = [];
    for (let i = 0; i < 6; i++) {
      const ang = (60 * i - 30) * Math.PI / 180;
      const x = h.cx + Math.cos(ang), y = h.cy + Math.sin(ang);
      const k = vKey(x, y);
      if (!vMap.has(k)) { const v = { id: vertices.length, x, y, hexes: [], neighbors: new Set(), edges: [], port: null }; vMap.set(k, v); vertices.push(v); }
      const v = vMap.get(k);
      v.hexes.push(h.id); h.vertices.push(v.id);
    }
    for (let i = 0; i < 6; i++) {
      const a = h.vertices[i], b = h.vertices[(i + 1) % 6];
      const k = [a, b].sort((m, n) => m - n).join('-');
      if (!eMap.has(k)) {
        const e = { id: edges.length, v: [a, b], hexes: [] };
        eMap.set(k, e); edges.push(e);
        vertices[a].neighbors.add(b); vertices[b].neighbors.add(a);
        vertices[a].edges.push(e.id); vertices[b].edges.push(e.id);
      }
      const e = eMap.get(k);
      e.hexes.push(h.id); h.edges.push(e.id);
    }
  }
  // ports: 9 coastal edges spaced around the island
  const coastal = edges.filter(e => e.hexes.length === 1)
    .map(e => ({ e, ang: Math.atan2((vertices[e.v[0]].y + vertices[e.v[1]].y) / 2, (vertices[e.v[0]].x + vertices[e.v[1]].x) / 2) }))
    .sort((a, b) => a.ang - b.ang);
  const portTypes = shuffle(['any','any','any','any','wood','brick','sheep','wheat','ore']);
  const usedV = new Set(); let pi = 0;
  for (let i = 0; i < coastal.length && pi < 9; i++) {
    const idx = Math.floor(i * coastal.length / 9) % coastal.length;
    const e = coastal[idx].e;
    if (usedV.has(e.v[0]) || usedV.has(e.v[1])) continue;
    const t = portTypes[pi++];
    vertices[e.v[0]].port = t; vertices[e.v[1]].port = t;
    usedV.add(e.v[0]); usedV.add(e.v[1]);
    e.port = t;
  }
  // fallback if spacing skipped some (shouldn't happen): fill remaining
  for (const { e } of coastal) {
    if (pi >= 9) break;
    if (usedV.has(e.v[0]) || usedV.has(e.v[1])) continue;
    const t = portTypes[pi++];
    vertices[e.v[0]].port = t; vertices[e.v[1]].port = t;
    usedV.add(e.v[0]); usedV.add(e.v[1]); e.port = t;
  }
  const desert = hexes.find(h => h.terrain === 'desert');
  return { hexes, vertices, edges, robber: desert.id };
}

/* ---------------- longest road ---------------- */
function longestRoad(board, edgeRoad, vertexBuilding, pid) {
  const myEdges = board.edges.filter(e => edgeRoad[e.id] === pid);
  if (!myEdges.length) return 0;
  const adj = new Map();
  for (const e of myEdges) {
    for (const v of e.v) { if (!adj.has(v)) adj.set(v, []); adj.get(v).push(e); }
  }
  let best = 0;
  const blocked = v => vertexBuilding[v] && vertexBuilding[v].player !== pid;
  function dfs(v, used, len) {
    if (len > best) best = len;
    if (blocked(v) && len > 0) return; // cannot pass through opponent building
    for (const e of adj.get(v) || []) {
      if (used.has(e.id)) continue;
      const nxt = e.v[0] === v ? e.v[1] : e.v[0];
      used.add(e.id); dfs(nxt, used, len + 1); used.delete(e.id);
    }
  }
  for (const e of myEdges) { dfs(e.v[0], new Set(), 0); dfs(e.v[1], new Set(), 0); }
  return best;
}

/* ---------------- rooms ---------------- */
const rooms = new Map();
function log(room, msg) { room.log.push(msg); if (room.log.length > 40) room.log.shift(); }
function newPlayer(name, isAI) {
  return { id: crypto.randomBytes(4).toString('hex'), name, isAI, token: crypto.randomBytes(12).toString('hex'),
    resources: emptyRes(), dev: [], knights: 0, lastSeen: Date.now() };
}
function createRoom(nickname) {
  let code; do { code = Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join(''); } while (rooms.has(code));
  const host = newPlayer(nickname, false);
  const room = { code, hostId: host.id, players: [host], phase: 'lobby', board: null,
    vertexBuilding: {}, edgeRoad: {}, current: 0, turnCount: 0, dice: null,
    setupOrder: [], setupIdx: 0, setupStep: 'settlement', lastSetupVertex: null,
    pendingDiscards: {}, robberMover: null, stealTargets: [], freeRoads: 0,
    devPlayed: false, offers: [], devDeck: [], longestRoadHolder: null, largestArmyHolder: null,
    winner: null, log: [], lastActive: Date.now(), aiTimer: null, aiActions: 0 };
  rooms.set(code, room);
  return { room, player: host };
}
const cur = room => room.players[room.current];
const byId = (room, id) => room.players.find(p => p.id === id);
function buildingsOf(room, pid) {
  return Object.entries(room.vertexBuilding).filter(([, b]) => b.player === pid)
    .map(([v, b]) => ({ vertex: +v, type: b.type }));
}
function roadsOf(room, pid) { return Object.keys(room.edgeRoad).filter(e => room.edgeRoad[e] === pid).map(Number); }
function vpOf(room, p, includeHidden) {
  let vp = 0;
  for (const b of buildingsOf(room, p.id)) vp += b.type === 'city' ? 2 : 1;
  if (room.longestRoadHolder === p.id) vp += 2;
  if (room.largestArmyHolder === p.id) vp += 2;
  if (includeHidden) vp += p.dev.filter(d => d.type === 'vp').length;
  return vp;
}
function updateAwards(room) {
  const lens = room.players.map(p => ({ id: p.id, len: longestRoad(room.board, room.edgeRoad, room.vertexBuilding, p.id) }));
  const maxLen = Math.max(...lens.map(l => l.len));
  if (maxLen >= 5) {
    const leaders = lens.filter(l => l.len === maxLen);
    if (leaders.length === 1) room.longestRoadHolder = leaders[0].id;
    else if (!leaders.some(l => l.id === room.longestRoadHolder)) room.longestRoadHolder = null;
  } else room.longestRoadHolder = null;
  const maxK = Math.max(...room.players.map(p => p.knights));
  if (maxK >= 3) {
    const leaders = room.players.filter(p => p.knights === maxK);
    if (leaders.length === 1) room.largestArmyHolder = leaders[0].id;
    else if (!leaders.some(p => p.id === room.largestArmyHolder)) room.largestArmyHolder = null;
  } else room.largestArmyHolder = null;
}
function checkWin(room) {
  if (room.phase === 'setup' || room.phase === 'lobby' || room.phase === 'finished') return;
  const p = cur(room);
  if (vpOf(room, p, true) >= 10) {
    room.phase = 'finished'; room.winner = p.id;
    log(room, '🏆 ' + p.name + ' 達到 10 分，獲勝！');
  }
}

/* ---------------- placement legality ---------------- */
function distanceOk(room, vid) {
  if (room.vertexBuilding[vid]) return false;
  for (const n of room.board.vertices[vid].neighbors) if (room.vertexBuilding[n]) return false;
  return true;
}
function roadConnected(room, pid, eid) {
  const e = room.board.edges[eid];
  for (const v of e.v) {
    const b = room.vertexBuilding[v];
    if (b && b.player === pid) return true;
    if (b && b.player !== pid) continue;
    for (const e2 of room.board.vertices[v].edges) if (room.edgeRoad[e2] === pid) return true;
  }
  return false;
}
function settlementConnected(room, pid, vid) {
  return room.board.vertices[vid].edges.some(e => room.edgeRoad[e] === pid);
}
function legalSettlements(room, pid, setup) {
  return room.board.vertices.filter(v => distanceOk(room, v.id) && (setup || settlementConnected(room, pid, v.id))).map(v => v.id);
}
function legalRoads(room, pid, setupVertex) {
  return room.board.edges.filter(e => {
    if (room.edgeRoad[e.id]) return false;
    if (setupVertex != null) return e.v.includes(setupVertex);
    return roadConnected(room, pid, e.id);
  }).map(e => e.id);
}
function canAfford(p, cost) { return RES.every(r => p.resources[r] >= (cost[r] || 0)); }
function pay(p, cost) { for (const r of RES) p.resources[r] -= (cost[r] || 0); }
function portRate(room, pid, res) {
  let rate = 4;
  for (const b of buildingsOf(room, pid)) {
    const port = room.board.vertices[b.vertex].port;
    if (port === res) rate = Math.min(rate, 2);
    else if (port === 'any') rate = Math.min(rate, 3);
  }
  return rate;
}

/* ---------------- game flow ---------------- */
function startGame(room) {
  room.board = genBoard();
  room.vertexBuilding = {}; room.edgeRoad = {};
  room.devDeck = shuffle([...Array(14).fill('knight'), ...Array(5).fill('vp'),
    'roadBuilding','roadBuilding','yearOfPlenty','yearOfPlenty','monopoly','monopoly']);
  for (const p of room.players) { p.resources = emptyRes(); p.dev = []; p.knights = 0; }
  const order = room.players.map((_, i) => i);
  room.setupOrder = [...order, ...[...order].reverse()];
  room.setupIdx = 0; room.setupStep = 'settlement'; room.lastSetupVertex = null;
  room.current = room.setupOrder[0];
  room.phase = 'setup'; room.turnCount = 0; room.dice = null; room.winner = null;
  room.longestRoadHolder = null; room.largestArmyHolder = null; room.offers = [];
  log(room, '遊戲開始！依序放置村莊與道路（蛇形順序兩輪）。');
}
function setupActor(room) { return room.players[room.setupOrder[room.setupIdx]]; }
function advanceSetup(room) {
  room.setupIdx++;
  if (room.setupIdx >= room.setupOrder.length) {
    room.phase = 'roll'; room.current = 0; room.turnCount = 1;
    log(room, '設置完成，' + cur(room).name + ' 先擲骰子！');
  } else {
    room.current = room.setupOrder[room.setupIdx];
    room.setupStep = 'settlement';
  }
}
function produce(room, roll) {
  const gains = [];
  for (const h of room.board.hexes) {
    if (h.number !== roll || h.id === room.board.robber) continue;
    const res = TERRAIN_RES[h.terrain]; if (!res) continue;
    for (const vid of h.vertices) {
      const b = room.vertexBuilding[vid]; if (!b) continue;
      const amt = b.type === 'city' ? 2 : 1;
      byId(room, b.player).resources[res] += amt;
      gains.push(byId(room, b.player).name + ' +' + amt + RES_LABEL[res]);
    }
  }
  log(room, gains.length ? '生產：' + gains.join('、') : '這個點數沒有生產。');
}
function beginRobber(room, moverId, returnPhase) {
  room.robberMover = moverId; room.phase = 'robber';
  room.afterRobberPhase = returnPhase || 'main';
  log(room, byId(room, moverId).name + ' 移動強盜。');
}
function afterRobberMove(room) {
  const mover = room.robberMover;
  const hex = room.board.hexes[room.board.robber];
  const targets = new Set();
  for (const vid of hex.vertices) {
    const b = room.vertexBuilding[vid];
    if (b && b.player !== mover && totalRes(byId(room, b.player).resources) > 0) targets.add(b.player);
  }
  room.stealTargets = [...targets];
  if (room.stealTargets.length) room.phase = 'steal';
  else { room.phase = room.afterRobberPhase || 'main'; room.robberMover = null; }
}
function doSteal(room, targetId) {
  const mover = byId(room, room.robberMover), target = byId(room, targetId);
  const pool = [];
  for (const r of RES) for (let i = 0; i < target.resources[r]; i++) pool.push(r);
  if (pool.length) {
    const r = pool[Math.floor(Math.random() * pool.length)];
    target.resources[r]--; mover.resources[r]++;
    log(room, mover.name + ' 從 ' + target.name + ' 偷走 1 張資源。');
  }
  room.phase = room.afterRobberPhase || 'main'; room.robberMover = null; room.stealTargets = [];
}

/* ---------------- actions ---------------- */
function requireTurn(room, p) { if (cur(room).id !== p.id) throw new GameError('還沒輪到你'); }
function act(room, p, a) {
  room.lastActive = Date.now();
  const type = a.type;
  if (room.phase === 'finished') throw new GameError('遊戲已結束');
  switch (type) {
    case 'placeSettlement': {
      if (room.phase !== 'setup' || room.setupStep !== 'settlement') throw new GameError('現在不能放村莊');
      if (setupActor(room).id !== p.id) throw new GameError('還沒輪到你設置');
      const vid = a.vertex;
      if (!legalSettlements(room, p.id, true).includes(vid)) throw new GameError('這個位置不能放村莊（距離規則）');
      room.vertexBuilding[vid] = { player: p.id, type: 'settlement' };
      room.lastSetupVertex = vid; room.setupStep = 'road';
      // second settlement grants resources
      const placed = buildingsOf(room, p.id).length;
      if (placed === 2) {
        for (const hid of room.board.vertices[vid].hexes) {
          const res = TERRAIN_RES[room.board.hexes[hid].terrain];
          if (res) p.resources[res]++;
        }
        log(room, p.name + ' 放置第二個村莊並領取起始資源。');
      } else log(room, p.name + ' 放置村莊。');
      break;
    }
    case 'placeRoad': {
      if (room.phase !== 'setup' || room.setupStep !== 'road') throw new GameError('現在不能放道路');
      if (setupActor(room).id !== p.id) throw new GameError('還沒輪到你設置');
      if (!legalRoads(room, p.id, room.lastSetupVertex).includes(a.edge)) throw new GameError('道路必須接在剛放的村莊旁');
      room.edgeRoad[a.edge] = p.id;
      log(room, p.name + ' 放置道路。');
      advanceSetup(room);
      break;
    }
    case 'roll': {
      requireTurn(room, p);
      if (room.phase !== 'roll') throw new GameError('現在不能擲骰子');
      const d1 = 1 + Math.floor(Math.random() * 6), d2 = 1 + Math.floor(Math.random() * 6);
      room.dice = [d1, d2];
      log(room, p.name + ' 擲出 ' + d1 + ' + ' + d2 + ' = ' + (d1 + d2));
      if (d1 + d2 === 7) {
        room.pendingDiscards = {};
        for (const pl of room.players) {
          const t = totalRes(pl.resources);
          if (t > 7) room.pendingDiscards[pl.id] = Math.floor(t / 2);
        }
        if (Object.keys(room.pendingDiscards).length) {
          room.phase = 'discard';
          log(room, '擲到 7！手牌超過 7 張的玩家須棄掉一半。');
        } else beginRobber(room, p.id);
      } else { produce(room, d1 + d2); room.phase = 'main'; }
      break;
    }
    case 'discard': {
      const need = room.pendingDiscards[p.id];
      if (room.phase !== 'discard' || !need) throw new GameError('你不需要棄牌');
      const cards = a.cards || {};
      let sum = 0;
      for (const r of RES) { const n = cards[r] || 0; if (n < 0 || n > p.resources[r]) throw new GameError('棄牌數量不正確'); sum += n; }
      if (sum !== need) throw new GameError('必須棄掉 ' + need + ' 張');
      for (const r of RES) p.resources[r] -= (cards[r] || 0);
      delete room.pendingDiscards[p.id];
      log(room, p.name + ' 棄掉 ' + need + ' 張牌。');
      if (!Object.keys(room.pendingDiscards).length) beginRobber(room, cur(room).id);
      break;
    }
    case 'moveRobber': {
      if (room.phase !== 'robber' || room.robberMover !== p.id) throw new GameError('現在不能移動強盜');
      if (!room.board.hexes[a.hex] || a.hex === room.board.robber) throw new GameError('強盜必須移到不同格');
      room.board.robber = a.hex;
      log(room, p.name + ' 把強盜移到新位置。');
      afterRobberMove(room);
      break;
    }
    case 'steal': {
      if (room.phase !== 'steal' || room.robberMover !== p.id) throw new GameError('現在不能偷牌');
      if (!room.stealTargets.includes(a.targetId)) throw new GameError('不能偷這位玩家');
      doSteal(room, a.targetId);
      break;
    }
    case 'buildRoad': {
      requireTurn(room, p);
      if (room.phase !== 'main') throw new GameError('現在不能建造');
      if (roadsOf(room, p.id).length >= LIMITS.road) throw new GameError('道路已用完');
      if (!legalRoads(room, p.id).includes(a.edge)) throw new GameError('道路位置不合法');
      if (room.freeRoads > 0) room.freeRoads--;
      else { if (!canAfford(p, COSTS.road)) throw new GameError('資源不足'); pay(p, COSTS.road); }
      room.edgeRoad[a.edge] = p.id;
      log(room, p.name + ' 建造道路。');
      updateAwards(room);
      break;
    }
    case 'buildSettlement': {
      requireTurn(room, p);
      if (room.phase !== 'main') throw new GameError('現在不能建造');
      if (buildingsOf(room, p.id).filter(b => b.type === 'settlement').length >= LIMITS.settlement) throw new GameError('村莊已用完');
      if (!legalSettlements(room, p.id, false).includes(a.vertex)) throw new GameError('村莊位置不合法（距離/連接）');
      if (!canAfford(p, COSTS.settlement)) throw new GameError('資源不足');
      pay(p, COSTS.settlement);
      room.vertexBuilding[a.vertex] = { player: p.id, type: 'settlement' };
      log(room, p.name + ' 建造村莊！');
      updateAwards(room);
      break;
    }
    case 'buildCity': {
      requireTurn(room, p);
      if (room.phase !== 'main') throw new GameError('現在不能建造');
      const b = room.vertexBuilding[a.vertex];
      if (!b || b.player !== p.id || b.type !== 'settlement') throw new GameError('只能升級自己的村莊');
      if (buildingsOf(room, p.id).filter(x => x.type === 'city').length >= LIMITS.city) throw new GameError('城市已用完');
      if (!canAfford(p, COSTS.city)) throw new GameError('資源不足');
      pay(p, COSTS.city);
      b.type = 'city';
      log(room, p.name + ' 把村莊升級成城市！');
      break;
    }
    case 'buyDev': {
      requireTurn(room, p);
      if (room.phase !== 'main') throw new GameError('現在不能買發展卡');
      if (!room.devDeck.length) throw new GameError('發展卡已抽完');
      if (!canAfford(p, COSTS.dev)) throw new GameError('資源不足');
      pay(p, COSTS.dev);
      const card = room.devDeck.pop();
      p.dev.push({ type: card, boughtTurn: room.turnCount });
      log(room, p.name + ' 買了一張發展卡。');
      break;
    }
    case 'playDev': {
      requireTurn(room, p);
      if (!['roll', 'main'].includes(room.phase)) throw new GameError('現在不能打發展卡');
      if (room.devPlayed) throw new GameError('每回合只能打一張發展卡');
      const idx = p.dev.findIndex(d => d.type === a.card && d.type !== 'vp' && d.boughtTurn < room.turnCount);
      if (idx < 0) throw new GameError('沒有可打的這張發展卡（剛買的要下回合才能打）');
      if (a.card !== 'knight' && room.phase !== 'main') throw new GameError('擲骰前只能打騎士');
      const card = a.card;
      if (card === 'yearOfPlenty') {
        const picks = a.picks || [];
        if (picks.length !== 2 || picks.some(r => !RES.includes(r))) throw new GameError('請選 2 張資源');
        picks.forEach(r => p.resources[r]++);
      } else if (card === 'monopoly') {
        if (!RES.includes(a.resource)) throw new GameError('請指定資源');
        let taken = 0;
        for (const pl of room.players) if (pl.id !== p.id) { taken += pl.resources[a.resource]; pl.resources[a.resource] = 0; }
        p.resources[a.resource] += taken;
        log(room, p.name + ' 使用壟斷，拿走全部' + RES_LABEL[a.resource] + '（' + taken + ' 張）。');
      } else if (card === 'roadBuilding') {
        room.freeRoads += 2;
      } else if (card === 'knight') {
        p.knights++;
        updateAwards(room);
      }
      p.dev.splice(idx, 1);
      room.devPlayed = true;
      log(room, p.name + ' 打出發展卡：' + DEV_LABEL[card]);
      if (card === 'knight') beginRobber(room, p.id, room.phase);
      break;
    }
    case 'bankTrade': {
      requireTurn(room, p);
      if (room.phase !== 'main') throw new GameError('現在不能交易');
      if (!RES.includes(a.give) || !RES.includes(a.get) || a.give === a.get) throw new GameError('交易資源不正確');
      const rate = portRate(room, p.id, a.give);
      if (p.resources[a.give] < rate) throw new GameError('需要 ' + rate + ' 張' + RES_LABEL[a.give]);
      p.resources[a.give] -= rate; p.resources[a.get]++;
      log(room, p.name + ' 用 ' + rate + ' 張' + RES_LABEL[a.give] + ' 向銀行換 1 張' + RES_LABEL[a.get] + '。');
      break;
    }
    case 'offerTrade': {
      requireTurn(room, p);
      if (room.phase !== 'main') throw new GameError('現在不能交易');
      const give = a.give || {}, get = a.get || {};
      let gSum = 0, tSum = 0;
      for (const r of RES) {
        if ((give[r] || 0) < 0 || (get[r] || 0) < 0) throw new GameError('數量不正確');
        if ((give[r] || 0) > p.resources[r]) throw new GameError('你沒有足夠的資源可提供');
        gSum += give[r] || 0; tSum += get[r] || 0;
      }
      if (!gSum || !tSum) throw new GameError('交易內容不能為空');
      const offer = { id: crypto.randomBytes(3).toString('hex'), from: p.id, give, get, responses: {} };
      room.offers.push(offer);
      log(room, p.name + ' 提出交易。');
      setTimeout(() => aiRespondOffers(room), AI_DELAY());
      break;
    }
    case 'acceptTrade': case 'declineTrade': {
      const offer = room.offers.find(o => o.id === a.offerId);
      if (!offer || offer.from === p.id) throw new GameError('找不到這個交易提議');
      offer.responses[p.id] = type === 'acceptTrade' ? 'accept' : 'decline';
      break;
    }
    case 'executeTrade': {
      requireTurn(room, p);
      const offer = room.offers.find(o => o.id === a.offerId && o.from === p.id);
      if (!offer) throw new GameError('找不到這個交易提議');
      if (offer.responses[a.playerId] !== 'accept') throw new GameError('對方尚未接受');
      const other = byId(room, a.playerId);
      for (const r of RES) {
        if (p.resources[r] < (offer.give[r] || 0)) throw new GameError('你的資源已不足');
        if (other.resources[r] < (offer.get[r] || 0)) throw new GameError('對方資源已不足');
      }
      for (const r of RES) {
        p.resources[r] += (offer.get[r] || 0) - (offer.give[r] || 0);
        other.resources[r] += (offer.give[r] || 0) - (offer.get[r] || 0);
      }
      room.offers = room.offers.filter(o => o.id !== offer.id);
      log(room, p.name + ' 與 ' + other.name + ' 完成交易。');
      break;
    }
    case 'cancelTrade': {
      room.offers = room.offers.filter(o => !(o.id === a.offerId && o.from === p.id));
      break;
    }
    case 'endTurn': {
      requireTurn(room, p);
      if (room.phase !== 'main') throw new GameError('現在不能結束回合');
      room.offers = [];
      room.freeRoads = 0; room.devPlayed = false; room.dice = null;
      room.current = (room.current + 1) % room.players.length;
      if (room.current === 0) room.turnCount++;
      room.phase = 'roll'; room.aiActions = 0;
      log(room, '輪到 ' + cur(room).name + '。');
      break;
    }
    default: throw new GameError('未知動作');
  }
  checkWin(room);
  scheduleAi(room);
}

/* ---------------- AI ---------------- */
function vertexScore(room, vid, pid) {
  let s = 0; const seen = new Set();
  for (const hid of room.board.vertices[vid].hexes) {
    const h = room.board.hexes[hid];
    if (h.number) s += pips(h.number);
    const res = TERRAIN_RES[h.terrain];
    if (res && !seen.has(res)) { s += 1.2; seen.add(res); }
  }
  const port = room.board.vertices[vid].port;
  if (port === 'any') s += 2; else if (port) s += 2.5;
  return s;
}
function aiDiscard(room, p, need) {
  const cards = {};
  const sorted = [...RES].sort((a, b) => p.resources[b] - p.resources[a]);
  let left = need;
  for (const r of sorted) { const n = Math.min(left, Math.max(0, p.resources[r] - 1)); cards[r] = n; left -= n; }
  for (const r of sorted) { if (!left) break; const n = Math.min(left, p.resources[r] - (cards[r] || 0)); cards[r] = (cards[r] || 0) + n; left -= n; }
  return cards;
}
function aiRespondOffers(room) {
  for (const offer of room.offers) {
    for (const p of room.players) {
      if (!p.isAI || p.id === offer.from || offer.responses[p.id]) continue;
      const canPay = RES.every(r => p.resources[r] >= (offer.get[r] || 0));
      const giveSum = RES.reduce((s, r) => s + (offer.give[r] || 0), 0);
      const getSum = RES.reduce((s, r) => s + (offer.get[r] || 0), 0);
      const needsWhatOffered = RES.some(r => (offer.give[r] || 0) > 0 && p.resources[r] === 0);
      offer.responses[p.id] = (canPay && giveSum >= getSum && needsWhatOffered) ? 'accept' : 'decline';
    }
  }
}
function aiStep(room) {
  if (room.phase === 'finished' || room.phase === 'lobby') return;
  // discards first
  const discId = Object.keys(room.pendingDiscards).find(id => byId(room, id).isAI);
  if (room.phase === 'discard' && discId) {
    const p = byId(room, discId);
    act(room, p, { type: 'discard', cards: aiDiscard(room, p, room.pendingDiscards[discId]) });
    return;
  }
  if ((room.phase === 'robber' || room.phase === 'steal') && room.robberMover && byId(room, room.robberMover).isAI) {
    const p = byId(room, room.robberMover);
    if (room.phase === 'steal') {
      const target = room.stealTargets.sort((a, b) => totalRes(byId(room, b).resources) - totalRes(byId(room, a).resources))[0];
      act(room, p, { type: 'steal', targetId: target });
    } else {
      // place robber on hex hurting opponents most, not self
      let best = null, bestScore = -1e9;
      for (const h of room.board.hexes) {
        if (h.id === room.board.robber || !h.number) continue;
        let s = 0;
        for (const vid of h.vertices) {
          const b = room.vertexBuilding[vid]; if (!b) continue;
          const w = pips(h.number) * (b.type === 'city' ? 2 : 1);
          s += b.player === p.id ? -w * 2 : w * (1 + vpOf(room, byId(room, b.player), false) / 5);
        }
        if (s > bestScore) { bestScore = s; best = h.id; }
      }
      act(room, p, { type: 'moveRobber', hex: best != null ? best : (room.board.robber + 1) % 19 });
    }
    return;
  }
  const p = room.phase === 'setup' ? setupActor(room) : cur(room);
  if (!p.isAI) return;
  if (room.phase === 'setup') {
    if (room.setupStep === 'settlement') {
      const spots = legalSettlements(room, p.id, true)
        .sort((a, b) => vertexScore(room, b, p.id) - vertexScore(room, a, p.id));
      act(room, p, { type: 'placeSettlement', vertex: spots[0] });
    } else {
      const roads = legalRoads(room, p.id, room.lastSetupVertex);
      const scored = roads.map(eid => {
        const e = room.board.edges[eid];
        const other = e.v[0] === room.lastSetupVertex ? e.v[1] : e.v[0];
        return { eid, s: vertexScore(room, other, p.id) };
      }).sort((a, b) => b.s - a.s);
      act(room, p, { type: 'placeRoad', edge: scored[0].eid });
    }
    return;
  }
  if (room.phase === 'roll') {
    // play knight if robber blocks own production
    const robberHex = room.board.hexes[room.board.robber];
    const blocked = robberHex.vertices.some(v => room.vertexBuilding[v] && room.vertexBuilding[v].player === p.id);
    const hasKnight = p.dev.some(d => d.type === 'knight' && d.boughtTurn < room.turnCount);
    if (hasKnight && blocked && !room.devPlayed) { act(room, p, { type: 'playDev', card: 'knight' }); return; }
    act(room, p, { type: 'roll' });
    return;
  }
  if (room.phase !== 'main') return;
  room.aiActions++;
  if (room.aiActions > 40) { act(room, p, { type: 'endTurn' }); return; }
  const tryAct = a => { try { act(room, p, a); return true; } catch { return false; } };
  // free roads from dev card
  if (room.freeRoads > 0) {
    const roads = legalRoads(room, p.id);
    if (roads.length && roadsOf(room, p.id).length < LIMITS.road) {
      if (tryAct({ type: 'buildRoad', edge: aiBestRoad(room, p) })) return;
    }
    room.freeRoads = 0;
  }
  // dev cards
  if (!room.devPlayed) {
    const playable = p.dev.filter(d => d.type !== 'vp' && d.boughtTurn < room.turnCount).map(d => d.type);
    if (playable.includes('yearOfPlenty')) {
      const lacking = RES.filter(r => p.resources[r] === 0);
      const picks = [lacking[0] || 'ore', lacking[1] || 'wheat'];
      if (tryAct({ type: 'playDev', card: 'yearOfPlenty', picks })) return;
    }
    if (playable.includes('monopoly')) {
      const counts = RES.map(r => room.players.filter(x => x.id !== p.id).reduce((s, x) => s + x.resources[r], 0));
      const best = RES[counts.indexOf(Math.max(...counts))];
      if (Math.max(...counts) >= 4 && tryAct({ type: 'playDev', card: 'monopoly', resource: best })) return;
    }
    if (playable.includes('roadBuilding') && roadsOf(room, p.id).length <= 13) {
      if (tryAct({ type: 'playDev', card: 'roadBuilding' })) return;
    }
    if (playable.includes('knight') && p.knights >= 2) {
      if (tryAct({ type: 'playDev', card: 'knight' })) return;
    }
  }
  // city
  if (canAfford(p, COSTS.city)) {
    const mine = buildingsOf(room, p.id).filter(b => b.type === 'settlement')
      .sort((a, b) => vertexScore(room, b.vertex, p.id) - vertexScore(room, a.vertex, p.id));
    if (mine.length && tryAct({ type: 'buildCity', vertex: mine[0].vertex })) return;
  }
  // settlement
  const spots = legalSettlements(room, p.id, false)
    .sort((a, b) => vertexScore(room, b, p.id) - vertexScore(room, a, p.id));
  if (spots.length && canAfford(p, COSTS.settlement)) {
    if (tryAct({ type: 'buildSettlement', vertex: spots[0] })) return;
  }
  // bank trade toward city/settlement/dev
  const goals = [COSTS.city, COSTS.settlement, COSTS.dev];
  for (const goal of goals) {
    if (canAfford(p, goal)) continue;
    const missing = RES.filter(r => p.resources[r] < (goal[r] || 0));
    if (missing.length !== 1) continue;
    const surplus = RES.filter(r => r !== missing[0] && p.resources[r] - (goal[r] || 0) >= portRate(room, p.id, r))
      .sort((a, b) => p.resources[b] - p.resources[a])[0];
    if (surplus && tryAct({ type: 'bankTrade', give: surplus, get: missing[0] })) return;
  }
  // buy dev
  if (canAfford(p, COSTS.dev) && room.devDeck.length) {
    if (tryAct({ type: 'buyDev' })) return;
  }
  // road toward expansion / longest road
  if (canAfford(p, COSTS.road) && roadsOf(room, p.id).length < LIMITS.road) {
    const wantRoad = !spots.length || totalRes(p.resources) >= 8;
    if (wantRoad) { const e = aiBestRoad(room, p); if (e != null && tryAct({ type: 'buildRoad', edge: e })) return; }
  }
  act(room, p, { type: 'endTurn' });
}
function aiBestRoad(room, p) {
  const roads = legalRoads(room, p.id);
  if (!roads.length) return null;
  let best = roads[0], bestScore = -1e9;
  for (const eid of roads) {
    const e = room.board.edges[eid];
    let s = 0;
    for (const v of e.v) {
      if (distanceOk(room, v)) s = Math.max(s, vertexScore(room, v, p.id));
      for (const n of room.board.vertices[v].neighbors)
        if (distanceOk(room, n)) s = Math.max(s, vertexScore(room, n, p.id) - 3);
    }
    if (s > bestScore) { bestScore = s; best = eid; }
  }
  return best;
}
function aiNeeded(room) {
  if (room.phase === 'lobby' || room.phase === 'finished') return false;
  if (room.phase === 'discard') return Object.keys(room.pendingDiscards).some(id => byId(room, id).isAI);
  if ((room.phase === 'robber' || room.phase === 'steal') && room.robberMover) return byId(room, room.robberMover).isAI;
  const p = room.phase === 'setup' ? setupActor(room) : cur(room);
  return p.isAI;
}
function scheduleAi(room) {
  if (room.aiTimer) return;
  if (!aiNeeded(room)) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    try { aiStep(room); } catch (e) { /* AI should never throw; guard */ }
    scheduleAi(room);
  }, AI_DELAY());
}

/* ---------------- state view ---------------- */
function publicState(room, viewer) {
  const b = room.board;
  const isMyTurn = room.phase === 'setup' ? setupActor(room).id === viewer.id : cur(room).id === viewer.id;
  const state = {
    code: room.code, phase: room.phase, hostId: room.hostId, youId: viewer.id,
    currentId: room.phase === 'setup' ? setupActor(room).id : cur(room).id,
    setupStep: room.phase === 'setup' ? room.setupStep : null,
    dice: room.dice, turnCount: room.turnCount, winner: room.winner,
    pendingDiscards: room.pendingDiscards, robberMover: room.robberMover,
    stealTargets: room.phase === 'steal' && room.robberMover === viewer.id ? room.stealTargets : [],
    freeRoads: isMyTurn ? room.freeRoads : 0,
    devPlayed: room.devPlayed, devDeckCount: room.devDeck.length,
    longestRoadHolder: room.longestRoadHolder, largestArmyHolder: room.largestArmyHolder,
    offers: room.offers, log: room.log.slice(-25),
    players: room.players.map((p, i) => ({
      id: p.id, name: p.name, isAI: p.isAI, color: COLORS[i % 4],
      resourceCount: totalRes(p.resources), devCount: p.dev.length, knights: p.knights,
      roads: roadsOf(room, p.id).length,
      settlements: buildingsOf(room, p.id).filter(x => x.type === 'settlement').length,
      cities: buildingsOf(room, p.id).filter(x => x.type === 'city').length,
      longestRoad: b ? longestRoad(b, room.edgeRoad, room.vertexBuilding, p.id) : 0,
      vp: vpOf(room, p, p.id === viewer.id || room.phase === 'finished'),
      vpPublic: vpOf(room, p, false),
    })),
    you: {
      resources: viewer.resources,
      dev: viewer.dev.map(d => ({ type: d.type, playable: d.type !== 'vp' && d.boughtTurn < room.turnCount && !room.devPlayed })),
      ports: [...new Set(buildingsOf(room, viewer.id).map(x => b.vertices[x.vertex].port).filter(Boolean))],
      rates: Object.fromEntries(RES.map(r => [r, portRate(room, viewer.id, r)])),
    },
  };
  if (b) {
    state.board = {
      hexes: b.hexes.map(h => ({ id: h.id, cx: h.cx, cy: h.cy, terrain: h.terrain, number: h.number, vertices: h.vertices })),
      vertices: b.vertices.map(v => ({ id: v.id, x: v.x, y: v.y, port: v.port })),
      edges: b.edges.map(e => ({ id: e.id, v: e.v, port: e.port || null })),
      robber: b.robber,
      buildings: room.vertexBuilding, roads: room.edgeRoad,
    };
    if (isMyTurn && room.phase === 'setup') {
      state.legal = room.setupStep === 'settlement'
        ? { settlements: legalSettlements(room, viewer.id, true) }
        : { roads: legalRoads(room, viewer.id, room.lastSetupVertex) };
    } else if (isMyTurn && room.phase === 'main') {
      state.legal = {
        settlements: legalSettlements(room, viewer.id, false),
        roads: legalRoads(room, viewer.id),
        cities: buildingsOf(room, viewer.id).filter(x => x.type === 'settlement').map(x => x.vertex),
      };
    }
  }
  return state;
}

/* ---------------- HTTP ---------------- */
const rateMap = new Map();
function rateOk(ip) {
  const now = Date.now();
  const arr = (rateMap.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now); rateMap.set(ip, arr);
  return arr.length <= 2400;
}
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 16384) reject(new GameError('資料太大')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new GameError('格式錯誤')); } });
    req.on('error', reject);
  });
}
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) if (now - room.lastActive > 2 * 3600 * 1000) rooms.delete(code);
}, 600000).unref();

function createHandler() {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && parts.length === 0) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(CLIENT_HTML);
      }
      if (parts[0] !== 'api') { res.writeHead(404); return res.end('not found'); }
      if (!rateOk(clientIp(req) || 'x')) return send(res, 429, { error: '太頻繁了' });
      if (req.method === 'POST' && parts.length === 2 && parts[1] === 'rooms') {
        const body = await readBody(req);
        const nickname = String(body.nickname || '玩家').trim().slice(0, 12) || '玩家';
        const { room, player } = createRoom(nickname);
        return send(res, 200, { roomCode: room.code, playerId: player.id, token: player.token });
      }
      if (parts[1] !== 'rooms' || !parts[2]) return send(res, 404, { error: 'not found' });
      const room = rooms.get(parts[2].toUpperCase());
      if (!room) return send(res, 404, { error: '找不到房間' });
      const action = parts[3];
      if (req.method === 'GET' && action === 'state') {
        const token = url.searchParams.get('token');
        const viewer = room.players.find(p => p.token === token);
        if (!viewer) return send(res, 403, { error: '身分驗證失敗' });
        viewer.lastSeen = Date.now();
        room.lastActive = Date.now();
        return send(res, 200, publicState(room, viewer));
      }
      if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
      const body = await readBody(req);
      if (action === 'join') {
        // 暱稱回收: 同名真人玩家離線逾 30 秒時, 用原暱稱重新加入即可回到座位
        const reclaimName = String(body.nickname || '玩家').trim().slice(0, 12) || '玩家';
        const reclaim = room.players.find(p => !p.isAI && p.name === reclaimName && (!p.lastSeen || Date.now() - p.lastSeen > 30000));
        if (reclaim) {
          reclaim.lastSeen = Date.now();
          log(room, reclaim.name + ' 重新連線回到座位');
          return send(res, 200, { roomCode: room.code, playerId: reclaim.id, token: reclaim.token, rejoined: true });
        }
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始');
        if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
        const nickname = String(body.nickname || '玩家').trim().slice(0, 12) || '玩家';
        const player = newPlayer(nickname, false);
        room.players.push(player);
        log(room, nickname + ' 加入房間。');
        return send(res, 200, { roomCode: room.code, playerId: player.id, token: player.token });
      }
      const player = room.players.find(p => p.token === body.token);
      if (!player) return send(res, 403, { error: '身分驗證失敗' });
      player.lastSeen = Date.now();
      room.lastActive = Date.now();
      if (action === 'ai') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以加 AI');
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始');
        if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
        const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length % AI_NAMES.length], true);
        room.players.push(ai);
        log(room, ai.name + ' 加入房間。');
      } else if (action === 'start') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始');
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始');
        if (room.players.length < 2) throw new GameError('至少需要 2 位玩家（可加 AI）');
        startGame(room);
        scheduleAi(room);
      } else if (action === 'rematch') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以重開');
        room.phase = 'lobby'; room.board = null; room.winner = null; room.log = [];
        log(room, '回到大廳，準備再來一局。');
      } else if (action === 'action') {
        act(room, player, body);
      } else return send(res, 404, { error: 'not found' });
      return send(res, 200, publicState(room, player));
    } catch (e) {
      if (e instanceof GameError) return send(res, 400, { error: e.message });
      return send(res, 500, { error: '伺服器錯誤' });
    }
  };
}

if (require.main === module) {
  const PORT = process.env.PORT || 8790;
  const HOST = (process.env.RENDER || process.env.HOST) ? '0.0.0.0' : '127.0.0.1';
  http.createServer(createHandler()).listen(PORT, HOST, () => console.log('卡坦島伺服器 http://' + HOST + ':' + PORT));
}
module.exports = { createHandler, _internals: { genBoard, longestRoad, pips, COSTS, RES } };
