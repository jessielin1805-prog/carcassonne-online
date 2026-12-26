// 卡卡頌風格線上對戰伺服器 — Node 24, 僅使用內建模組 (http/fs/path/crypto)
// 啟動: node server.js   (PORT 環境變數可指定埠號, 預設 8787, 綁定 127.0.0.1)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 板塊定義 ----------
// edges: [N,E,S,W], 每邊 'C'城市 / 'R'道路 / 'F'草原
// segments: {type:'city'|'road', edges:[邊索引...]} — 同一 segment 的邊在板塊內部連通
const TILE_TYPES = [
  { name: '起始板塊',        edges: ['C','R','F','R'], segments: [{type:'city',edges:[0]},{type:'road',edges:[1,3]}], count: 0, start: true },
  { name: '直路',            edges: ['F','R','F','R'], segments: [{type:'road',edges:[1,3]}], count: 8 },
  { name: '彎路',            edges: ['F','F','R','R'], segments: [{type:'road',edges:[2,3]}], count: 9 },
  { name: 'T字路口',         edges: ['F','R','R','R'], segments: [{type:'road',edges:[1]},{type:'road',edges:[2]},{type:'road',edges:[3]}], count: 4 },
  { name: '十字路口',        edges: ['R','R','R','R'], segments: [{type:'road',edges:[0]},{type:'road',edges:[1]},{type:'road',edges:[2]},{type:'road',edges:[3]}], count: 1 },
  { name: '單邊城市',        edges: ['C','F','F','F'], segments: [{type:'city',edges:[0]}], count: 6 },
  { name: '單邊城市＋直路',  edges: ['C','R','F','R'], segments: [{type:'city',edges:[0]},{type:'road',edges:[1,3]}], count: 5 },
  { name: '單邊城市＋彎路',  edges: ['C','R','R','F'], segments: [{type:'city',edges:[0]},{type:'road',edges:[1,2]}], count: 4 },
  { name: '雙邊連通城市',    edges: ['C','F','C','F'], segments: [{type:'city',edges:[0,2]}], count: 3 },
  { name: '相鄰連通城市',    edges: ['C','C','F','F'], segments: [{type:'city',edges:[0,1]}], count: 4 },
  { name: '相鄰分離城市',    edges: ['C','C','F','F'], segments: [{type:'city',edges:[0]},{type:'city',edges:[1]}], count: 3 },
  { name: '三邊城市',        edges: ['C','C','C','F'], segments: [{type:'city',edges:[0,1,2]}], count: 4 },
  { name: '四邊城市',        edges: ['C','C','C','C'], segments: [{type:'city',edges:[0,1,2,3]}], count: 1 },
  { name: '單邊城市＋T字路', edges: ['C','R','R','R'], segments: [{type:'city',edges:[0]},{type:'road',edges:[1]},{type:'road',edges:[2]},{type:'road',edges:[3]}], count: 3 },
  { name: '修道院',          edges: ['F','F','F','F'], segments: [], monastery: true, count: 4 },
  { name: '修道院＋道路',    edges: ['F','F','R','F'], segments: [{type:'road',edges:[2]}], monastery: true, count: 2 },
  { name: '城市＋道路終止',  edges: ['C','F','R','F'], segments: [{type:'city',edges:[0]},{type:'road',edges:[2]}], count: 4 },
  { name: '相對分離城市',    edges: ['C','F','C','F'], segments: [{type:'city',edges:[0]},{type:'city',edges:[2]}], count: 3 },
  { name: '連角城市＋彎路',  edges: ['C','C','R','R'], segments: [{type:'city',edges:[0,1]},{type:'road',edges:[2,3]}], count: 3 },
];
const TOTAL_TILES = TILE_TYPES.reduce((s, t) => s + t.count, 0) + 1; // +1 起始板塊
if (TOTAL_TILES !== 72) throw new Error('板塊總數應為 72，實際 ' + TOTAL_TILES);

const DIRS = [{dx:0,dy:-1},{dx:1,dy:0},{dx:0,dy:1},{dx:-1,dy:0}]; // N,E,S,W
const OPP = [2,3,0,1];
const key = (x,y) => x + ',' + y;
const rotEdge = (e,r) => (e + r) % 4;

function rotatedEdges(type, r) {
  const out = [null,null,null,null];
  for (let i=0;i<4;i++) out[rotEdge(i,r)] = type.edges[i];
  return out;
}
function rotatedSegments(type, r) {
  return type.segments.map(s => ({ type: s.type, edges: s.edges.map(e => rotEdge(e,r)) }));
}

// ---------- 棋盤 / 地形邏輯 ----------
function placementLegal(board, typeId, x, y, r) {
  if (board.has(key(x,y))) return false;
  const type = TILE_TYPES[typeId];
  const edges = rotatedEdges(type, r);
  let adjacent = false;
  for (let d=0;d<4;d++) {
    const n = board.get(key(x+DIRS[d].dx, y+DIRS[d].dy));
    if (!n) continue;
    adjacent = true;
    const nEdges = rotatedEdges(TILE_TYPES[n.type], n.rotation);
    if (edges[d] !== nEdges[OPP[d]]) return false;
  }
  return adjacent;
}
function legalPlacements(board, typeId) {
  const candidates = new Set();
  for (const t of board.values()) {
    for (let d=0;d<4;d++) {
      const cx = t.x + DIRS[d].dx, cy = t.y + DIRS[d].dy;
      if (!board.has(key(cx,cy))) candidates.add(key(cx,cy));
    }
  }
  const out = [];
  for (const k of candidates) {
    const [x,y] = k.split(',').map(Number);
    for (let r=0;r<4;r++) if (placementLegal(board, typeId, x, y, r)) out.push({x,y,rotation:r});
  }
  return out;
}
// 計算所有地形 (連通元件)。回傳 [{kind, tiles:Set, nodes:[{k,seg}], meeples:[{playerId,k,seg}], complete, filled}]
function computeFeatures(board) {
  const parent = new Map();
  const find = a => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a);} return a; };
  const union = (a,b) => { a=find(a); b=find(b); if (a!==b) parent.set(a,b); };
  const nodeId = (k, seg) => k + '|' + seg;
  const segOf = new Map(); // nodeId -> {type, edges(rotated), k}
  for (const t of board.values()) {
    const k = key(t.x,t.y);
    const segs = rotatedSegments(TILE_TYPES[t.type], t.rotation);
    segs.forEach((s, i) => { parent.set(nodeId(k,i), nodeId(k,i)); segOf.set(nodeId(k,i), {type:s.type, edges:s.edges, k}); });
  }
  for (const t of board.values()) {
    const k = key(t.x,t.y);
    const segs = rotatedSegments(TILE_TYPES[t.type], t.rotation);
    segs.forEach((s, i) => {
      for (const d of s.edges) {
        const nk = key(t.x+DIRS[d].dx, t.y+DIRS[d].dy);
        const n = board.get(nk);
        if (!n) continue;
        const nSegs = rotatedSegments(TILE_TYPES[n.type], n.rotation);
        nSegs.forEach((ns, j) => { if (ns.type === s.type && ns.edges.includes(OPP[d])) union(nodeId(k,i), nodeId(nk,j)); });
      }
    });
  }
  const groups = new Map();
  for (const id of parent.keys()) {
    const root = find(id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(id);
  }
  const features = [];
  for (const ids of groups.values()) {
    const tiles = new Set(); const nodes = []; const meeples = [];
    let complete = true;
    for (const id of ids) {
      const info = segOf.get(id);
      tiles.add(info.k);
      const segIdx = Number(id.split('|')[1]);
      nodes.push({k: info.k, seg: segIdx});
      const [tx,ty] = info.k.split(',').map(Number);
      for (const d of info.edges) if (!board.has(key(tx+DIRS[d].dx, ty+DIRS[d].dy))) complete = false;
      const tile = board.get(info.k);
      for (const m of tile.meeples) if (m.seg === segIdx) meeples.push({playerId: m.playerId, k: info.k, seg: segIdx});
    }
    features.push({ kind: segOf.get(ids[0]).type, tiles, nodes, meeples, complete });
  }
  for (const t of board.values()) {
    if (!TILE_TYPES[t.type].monastery) continue;
    let filled = 0;
    for (let dx=-1;dx<=1;dx++) for (let dy=-1;dy<=1;dy++) {
      if (dx===0 && dy===0) continue;
      if (board.has(key(t.x+dx, t.y+dy))) filled++;
    }
    const meeples = t.meeples.filter(m => m.seg === 'monastery').map(m => ({playerId:m.playerId, k:key(t.x,t.y), seg:'monastery'}));
    features.push({ kind:'monastery', tiles:new Set([key(t.x,t.y)]), nodes:[{k:key(t.x,t.y), seg:'monastery'}], meeples, complete: filled===8, filled });
  }
  return features;
}
function featurePoints(f, endGame) {
  if (f.kind === 'city') return f.complete ? 2*f.tiles.size : (endGame ? f.tiles.size : 0);
  if (f.kind === 'road') return f.tiles.size;
  if (f.kind === 'monastery') return f.filled === 8 ? 9 : (endGame ? 1 + f.filled : 0);
  return 0;
}
function majorityWinners(f) {
  const counts = new Map();
  for (const m of f.meeples) counts.set(m.playerId, (counts.get(m.playerId)||0)+1);
  const max = Math.max(...counts.values());
  return [...counts.entries()].filter(([,c]) => c === max).map(([id]) => id);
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
  if (room.log.length > 60) room.log.splice(0, room.log.length - 60);
}
function buildDeck() {
  const deck = [];
  TILE_TYPES.forEach((t, i) => { for (let c=0;c<t.count;c++) deck.push(i); });
  for (let i=deck.length-1;i>0;i--) { const j = crypto.randomInt(i+1); [deck[i],deck[j]] = [deck[j],deck[i]]; }
  return deck;
}
function newRoom(hostName) {
  evictRooms();
  if (rooms.size >= MAX_ROOMS) return null;
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const host = { id: randHex(6), name: hostName, token: randHex(16), isAI: false, score: 0, meeplesLeft: 7, lastSeen: Date.now() };
  const room = {
    code, hostId: host.id, players: [host], phase: 'lobby',
    board: new Map(), deck: [], currentTile: null, currentIdx: 0,
    discarded: 0, log: [], aiTimer: null, createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, hostName + ' 建立了房間');
  return { room, player: host };
}
function resetGame(room) {
  room.board = new Map();
  room.board.set(key(0,0), { x:0, y:0, type:0, rotation:0, meeples: [] });
  room.deck = buildDeck();
  room.discarded = 0;
  room.currentIdx = 0;
  room.currentTile = null;
  for (const p of room.players) { p.score = 0; p.meeplesLeft = 7; }
}
function startGame(room) {
  resetGame(room);
  room.phase = 'playing';
  log(room, '遊戲開始！共 72 張板塊');
  drawNext(room);
}
function finishGame(room) {
  room.phase = 'finished';
  room.currentTile = null;
  const features = computeFeatures(room.board);
  for (const f of features) {
    if (!f.meeples.length) continue;
    const pts = featurePoints(f, true);
    if (pts <= 0) continue;
    const winners = majorityWinners(f);
    for (const wid of winners) {
      const p = room.players.find(pl => pl.id === wid);
      if (p) { p.score += pts; log(room, '終局結算：' + p.name + ' 的' + kindName(f.kind) + ' +' + pts + ' 分'); }
    }
    returnMeeples(room, f);
  }
  const ranked = [...room.players].sort((a,b) => b.score - a.score);
  log(room, '遊戲結束！冠軍：' + ranked.map(p => p.name + '（' + p.score + ' 分）').slice(0,1).join(''));
}
function kindName(kind) { return kind === 'city' ? '城市' : kind === 'road' ? '道路' : '修道院'; }
function returnMeeples(room, f) {
  for (const m of f.meeples) {
    const tile = room.board.get(m.k);
    if (tile) tile.meeples = tile.meeples.filter(mm => !(mm.seg === m.seg && mm.playerId === m.playerId));
    const p = room.players.find(pl => pl.id === m.playerId);
    if (p) p.meeplesLeft++;
  }
}
function scoreCompletions(room) {
  const features = computeFeatures(room.board);
  for (const f of features) {
    if (!f.complete || !f.meeples.length) continue;
    const pts = featurePoints(f, false);
    const winners = majorityWinners(f);
    for (const wid of winners) {
      const p = room.players.find(pl => pl.id === wid);
      if (p) { p.score += pts; log(room, p.name + ' 完成了' + kindName(f.kind) + '，+' + pts + ' 分'); }
    }
    returnMeeples(room, f);
  }
}
function drawNext(room) {
  while (room.deck.length > 0) {
    const t = room.deck.pop();
    if (legalPlacements(room.board, t).length > 0) {
      room.currentTile = t;
      scheduleAI(room);
      return;
    }
    room.discarded++;
    log(room, '板塊「' + TILE_TYPES[t].name + '」無處可放，已棄牌');
  }
  finishGame(room);
}
function currentPlayer(room) { return room.players[room.currentIdx]; }

class GameError extends Error { constructor(msg, status=400) { super(msg); this.status = status; } }

function applyPlace(room, player, x, y, rotation, meeple) {
  if (room.phase !== 'playing') throw new GameError('遊戲尚未開始或已結束');
  if (currentPlayer(room).id !== player.id) throw new GameError('還沒輪到你', 403);
  if (room.currentTile === null) throw new GameError('目前沒有可放置的板塊');
  if (!Number.isInteger(x) || !Number.isInteger(y) || ![0,1,2,3].includes(rotation)) throw new GameError('放置參數不正確');
  const typeId = room.currentTile;
  const type = TILE_TYPES[typeId];
  if (!placementLegal(room.board, typeId, x, y, rotation)) throw new GameError('這個位置不能放（邊緣地形不吻合或未相鄰）');
  const tile = { x, y, type: typeId, rotation, meeples: [] };
  room.board.set(key(x,y), tile);
  try {
    if (meeple !== null && meeple !== undefined) {
      if (player.meeplesLeft <= 0) throw new GameError('米寶用完了');
      if (meeple === 'monastery') {
        if (!type.monastery) throw new GameError('這張板塊沒有修道院');
      } else if (Number.isInteger(meeple)) {
        if (meeple < 0 || meeple >= type.segments.length) throw new GameError('米寶位置不正確');
        const features = computeFeatures(room.board);
        const f = features.find(f => f.nodes.some(n => n.k === key(x,y) && n.seg === meeple));
        if (!f) throw new GameError('找不到該地形');
        if (f.meeples.length > 0) throw new GameError('這個地形已經有人佔領了');
      } else throw new GameError('米寶參數不正確');
      tile.meeples.push({ seg: meeple, playerId: player.id });
      player.meeplesLeft--;
    }
  } catch (e) {
    room.board.delete(key(x,y));
    throw e;
  }
  log(room, player.name + ' 放置了「' + type.name + '」' + (meeple !== null && meeple !== undefined ? '，並派出米寶' : ''));
  room.currentTile = null;
  scoreCompletions(room);
  room.currentIdx = (room.currentIdx + 1) % room.players.length;
  drawNext(room);
}

// ---------- AI ----------
function cloneBoard(board) {
  const m = new Map();
  for (const [k,t] of board) m.set(k, { x:t.x, y:t.y, type:t.type, rotation:t.rotation, meeples: t.meeples.map(mm => ({...mm})) });
  return m;
}
function evaluateMove(room, ai, placement) {
  const board = cloneBoard(room.board);
  const typeId = room.currentTile;
  const type = TILE_TYPES[typeId];
  const tile = { x: placement.x, y: placement.y, type: typeId, rotation: placement.rotation, meeples: [] };
  board.set(key(placement.x, placement.y), tile);
  const features = computeFeatures(board);
  let base = 0;
  // 完成地形的即時得分（既有米寶）
  for (const f of features) {
    if (!f.complete || !f.meeples.length) continue;
    const pts = featurePoints(f, false);
    for (const wid of majorityWinners(f)) base += (wid === ai.id ? 10*pts : -8*pts);
  }
  // 擴張自己已佔領的地形
  for (const f of features) {
    if (f.meeples.some(m => m.playerId === ai.id) && f.nodes.some(n => n.k === key(placement.x, placement.y))) base += 0.5 * f.tiles.size;
  }
  // 米寶選項
  let bestMeeple = null, bestMeepleBonus = 0;
  if (ai.meeplesLeft > 0) {
    const options = [];
    type.segments.forEach((s, i) => options.push(i));
    if (type.monastery) options.push('monastery');
    for (const opt of options) {
      const f = features.find(f => f.nodes.some(n => n.k === key(placement.x, placement.y) && n.seg === opt));
      if (!f || f.meeples.length > 0) continue;
      const size = f.kind === 'monastery' ? 1 + f.filled : f.tiles.size;
      const pts = f.complete ? featurePoints(f, false) : 0;
      if (!f.complete && size < 2) continue;
      let bonus = 2 + size * 0.3 + (f.complete ? 10*pts : 0) + (f.kind === 'city' ? 0.2 : 0);
      if (bonus > bestMeepleBonus) { bestMeepleBonus = bonus; bestMeeple = opt; }
    }
  }
  return { score: base + bestMeepleBonus + Math.random()*0.4, meeple: bestMeeple };
}
function aiMove(room) {
  const ai = currentPlayer(room);
  if (!ai || !ai.isAI || room.phase !== 'playing' || room.currentTile === null) return;
  const placements = legalPlacements(room.board, room.currentTile);
  if (!placements.length) { drawNext(room); return; }
  let best = null;
  for (const pl of placements) {
    const ev = evaluateMove(room, ai, pl);
    if (!best || ev.score > best.score) best = { ...pl, meeple: ev.meeple, score: ev.score };
  }
  try {
    applyPlace(room, ai, best.x, best.y, best.rotation, best.meeple);
  } catch (e) {
    // 保底：隨機合法放置、不放米寶
    const pl = placements[Math.floor(Math.random()*placements.length)];
    applyPlace(room, ai, pl.x, pl.y, pl.rotation, null);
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

// ---------- 狀態序列化 ----------
function publicState(room, you) {
  const now = Date.now();
  return {
    roomCode: room.code,
    phase: room.phase,
    hostId: room.hostId,
    players: room.players.map(p => ({
      id: p.id, name: p.name, score: p.score, meeplesLeft: p.meeplesLeft,
      isAI: p.isAI, isHost: p.id === room.hostId, online: p.isAI || (now - p.lastSeen < 10000),
    })),
    board: [...room.board.values()].map(t => ({ x:t.x, y:t.y, type:t.type, rotation:t.rotation, meeples: t.meeples })),
    currentTile: room.currentTile,
    currentPlayerId: room.phase === 'playing' ? currentPlayer(room).id : null,
    deckCount: room.deck.length,
    discarded: room.discarded,
    totalTiles: TOTAL_TILES,
    tileTypes: TILE_TYPES.map(t => ({ name:t.name, edges:t.edges, segments:t.segments, monastery: !!t.monastery, count:t.count })),
    log: room.log.slice(-30),
    you: you ? { playerId: you.id, isHost: you.id === room.hostId, isCurrent: room.phase === 'playing' && currentPlayer(room).id === you.id } : null,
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
  return arr.length > 2400; // 輪詢型客戶端約 40 次/分鐘/人，同 IP 多人遊玩需較高上限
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

    const m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{5})\/(join|ai|start|place|rematch|state)$/);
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
        const p = { id: randHex(6), name: cleanNickname(body.nickname), token: randHex(16), isAI: false, score: 0, meeplesLeft: 7, lastSeen: Date.now() };
        room.players.push(p);
        log(room, p.name + ' 加入了房間');
        return sendJson(res, 200, { playerId: p.id, token: p.token });
      }
      const player = authPlayer(room, body.token || '');
      if (action === 'ai') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
        if (room.players.length >= 4) throw new GameError('房間已滿（最多 4 人）');
        const aiNames = ['AI 小卡', 'AI 阿頌', 'AI 城主'];
        const ai = { id: randHex(6), name: aiNames[room.players.filter(p => p.isAI).length] || 'AI', token: null, isAI: true, score: 0, meeplesLeft: 7, lastSeen: Date.now() };
        room.players.push(ai);
        log(room, ai.name + ' 加入了房間');
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'start') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
        if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
        if (room.players.length < 2) throw new GameError('至少需要 2 位玩家才能開始');
        startGame(room);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'place') {
        applyPlace(room, player, body.x, body.y, body.rotation, body.meeple === undefined ? null : body.meeple);
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'rematch') {
        if (player.id !== room.hostId) throw new GameError('只有房主可以重開一局', 403);
        if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
        room.phase = 'lobby';
        room.board = new Map(); room.deck = []; room.currentTile = null; room.discarded = 0;
        for (const p of room.players) { p.score = 0; p.meeplesLeft = 7; }
        log(room, '房主重開了一局，回到大廳');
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

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
server.listen(PORT, HOST, () => {
  console.log('卡卡頌線上對戰伺服器啟動: http://127.0.0.1:' + PORT + ' (板塊總數 ' + TOTAL_TILES + ')');
});
