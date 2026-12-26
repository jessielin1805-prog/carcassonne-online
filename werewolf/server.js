// 狼人殺 (Werewolf) 線上對戰伺服器 — Node.js, 僅使用內建模組 (http/fs/path/crypto)
// 啟動: node server.js   (PORT 環境變數可指定埠號, 預設 8793)
// HOST 環境變數或 RENDER 環境存在時綁定 0.0.0.0, 否則綁定 127.0.0.1
// 可匯出 createHandler() 掛載到其他伺服器的子路徑 (client 使用相對路徑 fetch)
'use strict';
const http = require('http');
function clientIp(req){ const x=req.headers&&req.headers['x-forwarded-for']; if(x) return String(x).split(',')[0].trim(); return req.socket.remoteAddress||'unknown'; } // Render 代理後 remoteAddress 是代理 IP，全體玩家共用會誤觸限流；改用 XFF 真實 IP
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 常數 ----------
const MIN_PLAYERS = 6;
const MAX_PLAYERS = 10;
const MAX_ROOMS = 200;
const ROLE_NAMES = { wolf:'狼人', seer:'預言家', witch:'女巫', hunter:'獵人', guard:'守衛', villager:'平民' };
// 人數 -> 身分配置
const ROLE_SETS = {
  6:  ['wolf','wolf','seer','witch','villager','villager'],
  7:  ['wolf','wolf','seer','witch','hunter','villager','villager'],
  8:  ['wolf','wolf','seer','witch','hunter','guard','villager','villager'],
  9:  ['wolf','wolf','wolf','seer','witch','hunter','guard','villager','villager'],
  10: ['wolf','wolf','wolf','seer','witch','hunter','guard','villager','villager','villager'],
};
// 各階段秒數 (乘上 room.scale; 快速模式 scale 較小)
const PHASE_SECONDS = {
  night_guard: 45, night_wolf: 45, night_seer: 45, night_witch: 45,
  discuss: 120, vote: 60, hunter: 30,
};
const EMPTY_STEP_SECONDS = 4; // 該身分不存在/已死亡時, 夜晚步驟仍短暫進行以免洩漏資訊
const AI_NAMES = ['AI 阿月','AI 小村','AI 夜貓','AI 阿石','AI 小麥','AI 老槐','AI 阿泉','AI 小燈','AI 阿霧'];

class GameError extends Error {
  constructor(message, status) { super(message); this.status = status || 400; }
}

// ---------- 工具 ----------
const rooms = new Map();
function randInt(n) { return Math.floor(Math.random() * n); }
function pick(arr) { return arr.length ? arr[randInt(arr.length)] : null; }
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = randInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function seatOf(room, p) { return room.players.indexOf(p) + 1; }
function byId(room, id) { return room.players.find(p => p.id === id) || null; }
function alivePlayers(room) { return room.players.filter(p => p.alive); }
function aliveWolves(room) { return room.players.filter(p => p.alive && p.role === 'wolf'); }
function aliveGood(room) { return room.players.filter(p => p.alive && p.role !== 'wolf'); }
function roleHolder(room, role) { return room.players.find(p => p.role === role) || null; }
function label(room, p) { return seatOf(room, p) + ' 號 ' + p.name; }

function log(room, msg) {
  room.publicLog.push({ msg, day: room.day, ts: Date.now() });
  if (room.publicLog.length > 300) room.publicLog.splice(0, room.publicLog.length - 300);
}
function plog(room, playerId, msg) {
  if (!room.privateLogs[playerId]) room.privateLogs[playerId] = [];
  room.privateLogs[playerId].push({ msg, day: room.day, ts: Date.now() });
  if (room.privateLogs[playerId].length > 100) room.privateLogs[playerId].shift();
}

// ---------- 房間 / 玩家 ----------
function newPlayer(name, isAI) {
  return {
    id: crypto.randomBytes(4).toString('hex'),
    token: isAI ? null : crypto.randomBytes(10).toString('hex'),
    name, isAI: !!isAI,
    alive: true, role: null, wins: 0,
    checks: [],                       // 預言家查驗紀錄 [{targetId, seat, result, day}]
    potions: { save: true, poison: true }, // 女巫藥水
    lastGuardId: null,                // 守衛上一晚守護對象
    ready: false,                     // 討論階段準備好
    lastWordsUsed: false,
    deathCause: null, deathDay: null,
    lastSeen: Date.now(), lastChatAt: 0, chatCountDay: -1, chatCount: 0,
  };
}
function newRoom(hostName) {
  if (rooms.size >= MAX_ROOMS) return null;
  let code;
  do { code = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5); } while (rooms.has(code));
  const host = newPlayer(hostName, false);
  const room = {
    code, hostId: host.id, players: [host],
    phase: 'lobby', phaseSeq: 0, day: 0, scale: 1,
    chat: [], publicLog: [], privateLogs: {},
    night: null, votes: {}, voteHistory: [], claims: [],
    revote: false, revoteCandidates: [], lastVote: null, lastDeaths: [],
    pendingHunter: null, afterHunter: null,
    winner: null, tally: { good: 0, wolf: 0 },
    deadline: null, timers: [],
    packDay: -1, packDayTarget: null,
    createdAt: Date.now(), lastActivity: Date.now(),
  };
  rooms.set(code, room);
  log(room, host.name + ' 建立了房間');
  return { room, player: host };
}

// 清除閒置房間 (2 小時)
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > 2 * 3600 * 1000) { clearRoomTimers(room); rooms.delete(code); }
  }
}, 10 * 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

function clearRoomTimers(room) {
  for (const t of room.timers) clearTimeout(t);
  room.timers = [];
}
function schedule(room, ms, fn) {
  const seq = room.phaseSeq;
  const t = setTimeout(() => { if (room.phaseSeq === seq) fn(); }, Math.max(1, ms));
  if (t.unref) t.unref();
  room.timers.push(t);
  return t;
}
function aiDelay(room, extra) {
  return (700 + Math.random() * 1800 + (extra || 0)) * room.scale;
}

// ---------- 勝負判定 ----------
function checkWin(room) {
  const wolves = aliveWolves(room).length;
  const good = aliveGood(room).length;
  if (wolves === 0) return 'good';
  if (wolves >= good) return 'wolf'; // 屠城簡化: 狼人數 >= 好人數即狼人勝
  return null;
}
function endGame(room, winner) {
  room.winner = winner;
  room.tally[winner]++;
  for (const p of room.players) {
    const side = p.role === 'wolf' ? 'wolf' : 'good';
    if (side === winner) p.wins++;
  }
  setPhase(room, 'ended');
  log(room, winner === 'good' ? '🎉 好人陣營獲勝！所有狼人都被找出了。' : '🐺 狼人陣營獲勝！村莊陷入了黑暗……');
}

// ---------- 死亡處理 ----------
function killPlayer(room, p, cause) {
  if (!p || !p.alive) return false;
  p.alive = false;
  p.deathCause = cause;
  p.deathDay = room.day;
  // 獵人被狼人殺害或被放逐時可開槍; 被毒死不能開槍
  if (p.role === 'hunter' && cause !== 'poison') room.pendingHunter = p.id;
  return true;
}
// 死亡結算後: 獵人開槍 -> 勝負判定 -> 下一階段 ('discuss' 或 'night')
function afterDeaths(room, next) {
  if (room.pendingHunter) {
    room.afterHunter = next;
    const hunter = byId(room, room.pendingHunter);
    log(room, '🏹 ' + label(room, hunter) + ' 是獵人！倒下前可以開槍帶走一個人。');
    setPhase(room, 'hunter');
    return;
  }
  const winner = checkWin(room);
  if (winner) { endGame(room, winner); return; }
  if (next === 'discuss') startDiscuss(room);
  else { room.day++; beginNight(room); }
}

// ---------- 階段推進 ----------
function phaseDurationMs(room, phase) {
  let sec = PHASE_SECONDS[phase] || 0;
  if (phase.indexOf('night_') === 0) {
    const role = phase.slice(6); // guard/wolf/seer/witch
    const hasActor = role === 'wolf'
      ? aliveWolves(room).length > 0
      : room.players.some(p => p.alive && p.role === role);
    if (!hasActor) sec = Math.min(sec, EMPTY_STEP_SECONDS);
  }
  return sec * 1000 * room.scale;
}
function setPhase(room, phase) {
  clearRoomTimers(room);
  room.phaseSeq++;
  room.phase = phase;
  const dur = phaseDurationMs(room, phase);
  room.deadline = dur > 0 ? Date.now() + dur : null;
  if (dur > 0) schedule(room, dur, () => onPhaseTimeout(room));
  scheduleAI(room, phase);
}
function onPhaseTimeout(room) {
  switch (room.phase) {
    case 'night_guard': advanceNight(room); break;
    case 'night_wolf': resolveWolfTarget(room); advanceNight(room); break;
    case 'night_seer': advanceNight(room); break;
    case 'night_witch': resolveDawn(room); break;
    case 'discuss': startVote(room, false, []); break;
    case 'vote': endVote(room); break;
    case 'hunter': hunterPass(room); break;
  }
}
function beginNight(room) {
  room.night = {
    guardTarget: null, guardDone: false,
    wolfVotes: {}, wolfTarget: undefined, packTarget: null,
    seerDone: false, witchDone: false,
    witchSave: false, witchPoison: null,
  };
  log(room, '🌙 第 ' + room.day + ' 夜，天黑請閉眼……');
  setPhase(room, 'night_guard');
}
function advanceNight(room) {
  if (room.phase === 'night_guard') setPhase(room, 'night_wolf');
  else if (room.phase === 'night_wolf') setPhase(room, 'night_seer');
  else if (room.phase === 'night_seer') setPhase(room, 'night_witch');
  else if (room.phase === 'night_witch') resolveDawn(room);
}
function resolveWolfTarget(room) {
  const counts = {};
  for (const targetId of Object.values(room.night.wolfVotes)) {
    counts[targetId] = (counts[targetId] || 0) + 1;
  }
  const entries = Object.entries(counts);
  if (!entries.length) { room.night.wolfTarget = null; return null; }
  const max = Math.max(...entries.map(e => e[1]));
  const top = entries.filter(e => e[1] === max).map(e => e[0]);
  room.night.wolfTarget = pick(top); // 平票隨機
  return room.night.wolfTarget;
}
// 天亮結算: 狼人襲擊 (守衛/解藥/同守同救) + 女巫毒藥
function resolveDawn(room) {
  if (room.night.wolfTarget === undefined) resolveWolfTarget(room);
  const night = room.night;
  const deaths = [];
  if (night.wolfTarget) {
    const victim = byId(room, night.wolfTarget);
    const guarded = night.guardTarget === night.wolfTarget;
    const saved = night.witchSave;
    if (victim && victim.alive) {
      if (guarded && saved) {
        // 同守同救: 死亡
        if (killPlayer(room, victim, 'wolf')) deaths.push(victim);
      } else if (!guarded && !saved) {
        if (killPlayer(room, victim, 'wolf')) deaths.push(victim);
      }
    }
  }
  if (night.witchPoison) {
    const poisoned = byId(room, night.witchPoison);
    if (poisoned && poisoned.alive && killPlayer(room, poisoned, 'poison')) deaths.push(poisoned);
  }
  room.lastDeaths = deaths.map(p => p.id);
  if (deaths.length) {
    log(room, '☀️ 天亮了。昨晚倒下的是：' + deaths.map(p => label(room, p)).join('、') + '。');
  } else {
    log(room, '☀️ 天亮了。昨晚是平安夜，沒有人倒下。');
  }
  room.night = null;
  afterDeaths(room, 'discuss');
}
function startDiscuss(room) {
  for (const p of room.players) p.ready = false;
  log(room, '💬 第 ' + room.day + ' 天白天討論開始，找出狼人吧！');
  setPhase(room, 'discuss');
}
function startVote(room, revote, candidates) {
  room.votes = {};
  room.revote = !!revote;
  room.revoteCandidates = candidates || [];
  log(room, revote ? '🗳️ 平票！在平票者之間重新投票。' : '🗳️ 投票時間：投出你認為的狼人。');
  setPhase(room, 'vote');
}
function endVote(room) {
  const counts = {};
  const detail = {};
  for (const [voterId, targetId] of Object.entries(room.votes)) {
    if (targetId === 'abstain') continue;
    counts[targetId] = (counts[targetId] || 0) + 1;
    detail[voterId] = targetId;
  }
  room.voteHistory.push({ day: room.day, votes: Object.assign({}, room.votes) });
  room.lastVote = { day: room.day, counts, detail, revote: room.revote };
  const entries = Object.entries(counts).filter(([id]) => { const p = byId(room, id); return p && p.alive; });
  if (!entries.length) {
    log(room, '🗳️ 沒有人被放逐（無有效票）。');
    afterDeaths(room, 'night');
    return;
  }
  const max = Math.max(...entries.map(e => e[1]));
  const top = entries.filter(e => e[1] === max).map(e => e[0]);
  if (top.length > 1) {
    if (!room.revote) {
      log(room, '🗳️ 投票平票：' + top.map(id => label(room, byId(room, id))).join('、') + '。');
      startVote(room, true, top);
    } else {
      log(room, '🗳️ 重新投票仍平票，今天沒有人被放逐。');
      afterDeaths(room, 'night');
    }
    return;
  }
  const exiled = byId(room, top[0]);
  log(room, '🗳️ 投票結果：' + label(room, exiled) + ' 被放逐（' + max + ' 票）。');
  killPlayer(room, exiled, 'exile');
  room.lastDeaths = [exiled.id];
  afterDeaths(room, 'night');
}
function hunterPass(room) {
  const hunter = byId(room, room.pendingHunter);
  room.pendingHunter = null;
  if (hunter) log(room, '🏹 獵人 ' + label(room, hunter) + ' 沒有開槍。');
  afterDeaths(room, room.afterHunter || 'discuss');
}
function hunterShoot(room, target) {
  const hunter = byId(room, room.pendingHunter);
  room.pendingHunter = null;
  killPlayer(room, target, 'hunter');
  room.lastDeaths = [target.id];
  log(room, '🏹 獵人 ' + label(room, hunter) + ' 開槍帶走了 ' + label(room, target) + '！');
  afterDeaths(room, room.afterHunter || 'discuss');
}

// ---------- 開局 / 重開 ----------
function startGame(room, opts) {
opts = opts || {};
const n = room.players.length;
if (n < MIN_PLAYERS || n > MAX_PLAYERS) throw new GameError('需要 ' + MIN_PLAYERS + '–' + MAX_PLAYERS + ' 位玩家才能開始');
room.scale = Math.min(1, Math.max(0.02, Number(opts.timerScale) || 1));
const roles = shuffle(ROLE_SETS[n]);
room.day = 1;
room.chat = []; room.claims = []; room.voteHistory = [];
room.lastVote = null; room.lastDeaths = []; room.winner = null;
room.pendingHunter = null; room.revote = false; room.revoteCandidates = [];
room.packDay = -1; room.packDayTarget = null;
room.players.forEach((p, i) => {
p.role = roles[i];
p.alive = true;
p.checks = [];
p.potions = { save: true, poison: true};
p.lastGuardId = null;
p.ready = false;
p.lastWordsUsed = false;
p.deathCause = null; p.deathDay = null;
p.chatCount = 0; p.chatCountDay = -1;
});
for (const p of room.players) {
plog(room, p.id, '你的身分是。');
if (p.role === 'wolf') {
const pack = room.players.filter(q => q.role === 'wolf' && q.id!== p.id);
plog(room, p.id, '你的狼人同伴是：' + pack.map(q => label(room, q)).join('、') + '。');
}
}
log(room, '🎭 遊戲開始！共 ' + n + ' 位玩家，身分已秘密發放。');
beginNight(room);
}
function rematch(room) {
clearRoomTimers(room);
room.phaseSeq++;
room.phase = 'lobby';
room.day = 0; room.night = null; room.votes = {}; room.winner = null;
room.pendingHunter = null; room.deadline = null;
room.chat = []; room.claims = []; room.voteHistory = [];
room.lastVote = null; room.lastDeaths = [];
for (const p of room.players) {
p.role = null; p.alive = true; p.checks = [];
p.potions = { save: true, poison: true};
p.lastGuardId = null; p.ready = false; p.lastWordsUsed = false;
p.deathCause = null; p.deathDay = null;
}
log(room, '房主重開了比賽，回到大廳（勝場紀錄保留）。');
}

// ---------- 玩家行動 ----------
function requireAlive(p) { if (!p.alive) throw new GameError('你已經出局，無法行動');}
function requireTarget(room, targetId, opts) {
opts = opts || {};
const t = byId(room, targetId);
if (!t) throw new GameError('找不到目標玩家');
if (!t.alive) throw new GameError('目標已經出局');
if (opts.notSelf && t.id === opts.notSelf) throw new GameError('不能選擇自己');
return t;
}
function applyAction(room, player, body) {
const type = body.type;
const targetId = body.targetId;
switch (type) {
case 'guard': {
if (room.phase!== 'night_guard') throw new GameError('現在不是守衛行動時間');
if (player.role!== 'guard') throw new GameError('你不是守衛');
requireAlive(player);
if (room.night.guardDone) throw new GameError('你今晚已經守護過了');
const t = requireTarget(room, targetId);
if (t.id === player.lastGuardId) throw new GameError('不能連續兩晚守護同一個人');
room.night.guardTarget = t.id;
room.night.guardDone = true;
player.lastGuardId = t.id;
plog(room, player.id, '第 ' + room.day + ' 夜，你守護了 ' + label(room, t) + '。');
advanceNight(room);
return;
}
case 'wolfVote': {
if (room.phase!== 'night_wolf') throw new GameError('現在不是狼人行動時間');
if (player.role!== 'wolf') throw new GameError('你不是狼人');
requireAlive(player);
const t = requireTarget(room, targetId);
if (t.role === 'wolf') throw new GameError('不能襲擊狼人同伴');
room.night.wolfVotes[player.id] = t.id;
if (aliveWolves(room).every(w => room.night.wolfVotes[w.id])) {
resolveWolfTarget(room);
advanceNight(room);
}
return;
}
case 'seerCheck': {
if (room.phase!== 'night_seer') throw new GameError('現在不是預言家行動時間');
if (player.role!== 'seer') throw new GameError('你不是預言家');
requireAlive(player);
if (room.night.seerDone) throw new GameError('你今晚已經查驗過了');
const t = requireTarget(room, targetId, { notSelf: player.id});
if (player.checks.some(c => c.targetId === t.id)) throw new GameError('你已經查驗過這位玩家');
const result = t.role === 'wolf'? 'wolf': 'good';
player.checks.push({ targetId: t.id, seat: seatOf(room, t), result, day: room.day});
room.night.seerDone = true;
plog(room, player.id, '第 ' + room.day + ' 夜查驗 ' + label(room, t) + '：' + (result === 'wolf'? '🐺 狼人！': '✅ 好人'));
advanceNight(room);
return;
}
case 'witchSave': {
if (room.phase!== 'night_witch') throw new GameError('現在不是女巫行動時間');
if (player.role!== 'witch') throw new GameError('你不是女巫');
requireAlive(player);
if (room.night.witchDone) throw new GameError('你今晚已經行動過了');
if (!player.potions.save) throw new GameError('解藥已經用過了');
if (!room.night.wolfTarget) throw new GameError('今晚沒有人被襲擊');
if (room.night.wolfTarget === player.id) throw new GameError('女巫不能用解藥救自己');
player.potions.save = false;
room.night.witchSave = true;
room.night.witchDone = true;
plog(room, player.id, '第 ' + room.day + ' 夜，你用解藥救了 ' + label(room, byId(room, room.night.wolfTarget)) + '。');
resolveDawn(room);
return;
}
case 'witchPoison': {
if (room.phase!== 'night_witch') throw new GameError('現在不是女巫行動時間');
if (player.role!== 'witch') throw new GameError('你不是女巫');
requireAlive(player);
if (room.night.witchDone) throw new GameError('你今晚已經行動過了');
if (!player.potions.poison) throw new GameError('毒藥已經用過了');
const t = requireTarget(room, targetId, { notSelf: player.id});
player.potions.poison = false;
room.night.witchPoison = t.id;
room.night.witchDone = true;
plog(room, player.id, '第 ' + room.day + ' 夜，你用毒藥毒了 ' + label(room, t) + '。');
resolveDawn(room);
return;
}
case 'witchPass': {
if (room.phase!== 'night_witch') throw new GameError('現在不是女巫行動時間');
if (player.role!== 'witch') throw new GameError('你不是女巫');
requireAlive(player);
if (room.night.witchDone) throw new GameError('你今晚已經行動過了');
room.night.witchDone = true;
resolveDawn(room);
return;
}
case 'hunterShoot': {
if (room.phase!== 'hunter' || room.pendingHunter!== player.id) throw new GameError('現在不是你開槍的時間');
const t = requireTarget(room, targetId, { notSelf: player.id});
hunterShoot(room, t);
return;
}
case 'hunterPass': {
if (room.phase!== 'hunter' || room.pendingHunter!== player.id) throw new GameError('現在不是你開槍的時間');
hunterPass(room);
return;
}
case 'chat': {
postChat(room, player, body.text, false);
return;
}
case 'ready': {
if (room.phase!== 'discuss') throw new GameError('現在不是討論時間');
requireAlive(player);
player.ready = true;
if (alivePlayers(room).every(p => p.ready)) startVote(room, false, []);
return;
}
case 'vote': {
if (room.phase!== 'vote') throw new GameError('現在不是投票時間');
requireAlive(player);
if (targetId === 'abstain') {
room.votes[player.id] = 'abstain';
} else {
const t = requireTarget(room, targetId, { notSelf: player.id});
if (room.revote &&!room.revoteCandidates.includes(t.id)) throw new GameError('重新投票只能投平票者');
room.votes[player.id] = t.id;
}
if (alivePlayers(room).every(p => room.votes[p.id]!== undefined)) endVote(room);
return;
}
default:
throw new GameError('未知的行動類型');
}
}
function postChat(room, player, text, isAI) {
if (room.phase!== 'discuss') throw new GameError('只有白天討論時間可以發言');
const clean = String(text || '').trim().slice(0, 200);
if (!clean) throw new GameError('發言內容不能空白');
let lastWords = false;
if (!player.alive) {
if (player.lastWordsUsed) throw new GameError('出局後只能留一句遺言');
player.lastWordsUsed = true;
lastWords = true;
}
if (!isAI) {
const now = Date.now();
if (now - player.lastChatAt < 800) throw new GameError('發言太頻繁，請稍等一下');
player.lastChatAt = now;
if (player.chatCountDay!== room.day) { player.chatCountDay = room.day; player.chatCount = 0;}
if (++player.chatCount > 20) throw new GameError('今天發言次數已達上限');
}
room.chat.push({
playerId: player.id, seat: seatOf(room, player), name: player.name,
text: clean, day: room.day, lastWords, ts: Date.now(),
});
if (room.chat.length > 300) room.chat.splice(0, room.chat.length - 300);
parseClaim(room, player, clean);
}
// 從公開發言解析「預言家查殺/金水」宣稱 (AI 與真人皆然), 供 AI 參考
function parseClaim(room, player, text) {
if (!/預言家/.test(text)) return;
const m = text.match(/(\d+)\s*號/);
if (!m) return;
const target = room.players[Number(m[1]) - 1];
if (!target || target.id === player.id) return;
let result = null;
if (/查殺|狼人|是狼/.test(text)) result = 'wolf';
else if (/金水|好人/.test(text)) result = 'good';
if (!result) return;
if (!room.claims.some(c => c.pid === player.id && c.targetId === target.id && c.result === result)) {
room.claims.push({ pid: player.id, day: room.day, kind: 'seer', targetId: target.id, result});
}
}

// ---------- AI ----------
function seerClaimants(room) {
const ids = [];
for (const c of room.claims) if (!ids.includes(c.pid)) ids.push(c.pid);
return ids.map(id => byId(room, id)).filter(p => p && p.alive);
}
function claimedWolfTargets(room, excludeClaimantId) {
return room.claims
.filter(c => c.result === 'wolf' && c.pid!== excludeClaimantId)
.map(c => byId(room, c.targetId))
.filter(p => p && p.alive);
}
// 公開資訊懷疑分數 (不使用隱藏身分; viewer 自己的已知資訊另外處理)
function suspicion(room, viewer, target) {
let score = Math.random() * 1.5;
const claimants = seerClaimants(room).map(p => p.id);
for (const h of room.voteHistory) {
const v = h.votes[target.id];
if (v && claimants.includes(v)) score += 2; // 投過自稱預言家的人
if (v === viewer.id) score += 1; // 投過我
}
for (const c of room.claims) {
if (c.targetId === target.id && c.result === 'wolf') score += 2.5; // 被查殺宣稱
if (c.targetId === target.id && c.result === 'good') score -= 2; // 被發金水
}
if (claimants.includes(target.id) && claimants.length > 1) score += 1; // 多人跳預言家, 互相可疑
return score;
}
function mostSuspicious(room, viewer, candidates) {
let best = null, bestScore = -Infinity;
for (const t of candidates) {
const s = suspicion(room, viewer, t);
if (s > bestScore) { bestScore = s; best = t;}
}
return best;
}
function packNightTarget(room) {
if (room.night.packTarget) return byId(room, room.night.packTarget);
const candidates = aliveGood(room);
if (!candidates.length) return null;
const claimants = seerClaimants(room).filter(p => p.role!== 'wolf');
let target = null;
if (claimants.length && Math.random() < 0.85) target = pick(claimants);
if (!target) {
// 優先襲擊昨天投過狼人的人
const wolfIds = room.players.filter(p => p.role === 'wolf').map(p => p.id);
const last = room.voteHistory[room.voteHistory.length - 1];
const threats = last? candidates.filter(p => wolfIds.includes(last.votes[p.id])): [];
target = threats.length && Math.random() < 0.6? pick(threats): pick(candidates);
}
room.night.packTarget = target.id;
return target;
}
function packDayTarget(room) {
if (room.packDay === room.day && room.packDayTarget) {
const t = byId(room, room.packDayTarget);
if (t && t.alive) return t;
}
const candidates = aliveGood(room);
if (!candidates.length) return null;
const claimants = seerClaimants(room).filter(p => p.role!== 'wolf');
const target = (claimants.length && Math.random() < 0.8)? pick(claimants): pick(candidates);
room.packDay = room.day;
room.packDayTarget = target.id;
return target;
}
function aiVoteTarget(room, ai) {
let candidates = alivePlayers(room).filter(p => p.id!== ai.id);
if (room.revote) candidates = candidates.filter(p => room.revoteCandidates.includes(p.id));
if (!candidates.length) return 'abstain';
if (ai.role === 'wolf') {
const t = packDayTarget(room);
if (t && candidates.includes(t)) return t.id;
const good = candidates.filter(p => p.role!== 'wolf');
return (pick(good) || pick(candidates)).id;
}
if (ai.role === 'seer') {
const known = ai.checks.filter(c => c.result === 'wolf').map(c => byId(room, c.targetId)).filter(p => p && p.alive && candidates.includes(p));
if (known.length) return known[0].id;
}
// 好人跟隨單一預言家宣稱的查殺
const claimants = seerClaimants(room).filter(p => p.id!== ai.id);
if (claimants.length === 1 && Math.random() < 0.85) {
const targets = claimedWolfTargets(room, ai.id).filter(p => candidates.includes(p));
if (targets.length) return targets[0].id;
}
const t = mostSuspicious(room, ai, candidates);
return t? t.id: 'abstain';
}
function aiChatText(room, ai) {
const seat = seatOf(room, ai);
if (ai.role === 'seer') {
const wolfCheck = ai.checks.find(c => c.result === 'wolf' && byId(room, c.targetId) && byId(room, c.targetId).alive
&&!room.claims.some(cl => cl.pid === ai.id && cl.targetId === c.targetId));
if (wolfCheck) return '我是預言家！我查了 ' + wolfCheck.seat + ' 號，他是狼人，今天先投他！';
const goodCheck = ai.checks.find(c => c.result === 'good' && byId(room, c.targetId) && byId(room, c.targetId).alive
&&!room.claims.some(cl => cl.pid === ai.id && cl.targetId === c.targetId));
if (goodCheck && room.day >= 2) return '我是預言家，' + goodCheck.seat + ' 號是我查過的金水，是好人，大家別投他。';
}
if (ai.role === 'wolf' && room.day >= 2) {
const firstWolf = aliveWolves(room)[0];
const alreadyClaimed = room.claims.some(c => c.pid === ai.id);
if (firstWolf && firstWolf.id === ai.id &&!alreadyClaimed && Math.random() < 0.55) {
const good = aliveGood(room);
if (good.length && Math.random() < 0.6) {
const t = pick(good);
return '我是預言家，我查了 ' + seatOf(room, t) + ' 號，他是狼人！跟我一起投他。';
}
const mate = aliveWolves(room).find(w => w.id!== ai.id);
if (mate) return '我是預言家，' + seatOf(room, mate) + ' 號是我的金水，是好人。';
}
}
const others = alivePlayers(room).filter(p => p.id!== ai.id);
const suspect = mostSuspicious(room, ai, others);
const claimants = seerClaimants(room).filter(p => p.id!== ai.id);
const templates = [];
if (suspect) {
templates.push('我覺得 ' + seatOf(room, suspect) + ' 號有點可疑，發言和投票都怪怪的。');
templates.push('先觀察 ' + seatOf(room, suspect) + ' 號吧，我對他不太放心。');
}
if (claimants.length === 1) templates.push('目前只有一位預言家跳出來，我先跟著他的查殺走。');
if (claimants.length > 1) templates.push('有兩位自稱預言家，裡面一定有狼在悍跳，要仔細分辨。');
templates.push('我是好人，大家冷靜分析，別亂投。');
templates.push('昨晚的死亡資訊很重要，想想誰最有動機。');
void seat;
return pick(templates);
}
function scheduleAI(room, phase) {
const aliveAI = room.players.filter(p => p.isAI && p.alive);
if (phase === 'night_guard') {
const guard = aliveAI.find(p => p.role === 'guard');
if (guard) schedule(room, aiDelay(room), () => {
if (room.phase!== 'night_guard' || room.night.guardDone) return;
const claimants = seerClaimants(room).filter(p => p.id!== guard.lastGuardId);
let target = claimants.length? claimants[0]: null;
if (!target) {
const cands = alivePlayers(room).filter(p => p.id!== guard.lastGuardId);
target = (guard.id!== guard.lastGuardId && Math.random() < 0.4)? guard: pick(cands);
}
if (target) { try { applyAction(room, guard, { type: 'guard', targetId: target.id});} catch (e) { /* ignore */}}
});
} else if (phase === 'night_wolf') {
aliveAI.filter(p => p.role === 'wolf').forEach((wolf, i) => {
schedule(room, aiDelay(room, i * 600), () => {
if (room.phase!== 'night_wolf') return;
const target = packNightTarget(room);
if (target) { try { applyAction(room, wolf, { type: 'wolfVote', targetId: target.id});} catch (e) { /* ignore */}}
});
});
} else if (phase === 'night_seer') {
const seer = aliveAI.find(p => p.role === 'seer');
if (seer) schedule(room, aiDelay(room), () => {
if (room.phase!== 'night_seer' || room.night.seerDone) return;
const cands = alivePlayers(room).filter(p => p.id!== seer.id &&!seer.checks.some(c => c.targetId === p.id));
const target = mostSuspicious(room, seer, cands) || pick(cands);
if (target) { try { applyAction(room, seer, { type: 'seerCheck', targetId: target.id});} catch (e) { /* ignore */}}
});
} else if (phase === 'night_witch') {
const witch = aliveAI.find(p => p.role === 'witch');
if (witch) schedule(room, aiDelay(room), () => {
if (room.phase!== 'night_witch' || room.night.witchDone) return;
const victimId = room.night.wolfTarget;
try {
if (victimId && victimId!== witch.id && witch.potions.save && (room.day === 1 || Math.random() < 0.75)) {
applyAction(room, witch, { type: 'witchSave'});
return;
}
if (witch.potions.poison && room.day >= 2) {
const claimed = claimedWolfTargets(room, witch.id).filter(p => p.id!== witch.id);
if (claimed.length && Math.random() < 0.7) {
applyAction(room, witch, { type: 'witchPoison', targetId: claimed[0].id});
return;
}
if (room.day >= 3) {
const cands = alivePlayers(room).filter(p => p.id!== witch.id);
const t = mostSuspicious(room, witch, cands);
if (t && suspicion(room, witch, t) > 3.5) {
applyAction(room, witch, { type: 'witchPoison', targetId: t.id});
return;
}
}
}
applyAction(room, witch, { type: 'witchPass'});
} catch (e) { /* ignore */}
});
} else if (phase === 'hunter') {
const hunter = byId(room, room.pendingHunter);
if (hunter && hunter.isAI) schedule(room, aiDelay(room), () => {
if (room.phase!== 'hunter' || room.pendingHunter!== hunter.id) return;
const claimed = claimedWolfTargets(room, hunter.id);
const cands = alivePlayers(room).filter(p => p.id!== hunter.id);
const target = claimed[0] || mostSuspicious(room, hunter, cands);
try {
if (target) applyAction(room, hunter, { type: 'hunterShoot', targetId: target.id});
else applyAction(room, hunter, { type: 'hunterPass'});
} catch (e) { /* ignore */}
});
} else if (phase === 'discuss') {
aliveAI.forEach((ai, i) => {
const willChat = ai.role === 'seer' || Math.random() < 0.75;
if (willChat) {
schedule(room, aiDelay(room, i * 900), () => {
if (room.phase!== 'discuss' ||!ai.alive) return;
try { postChat(room, ai, aiChatText(room, ai), true);} catch (e) { /* ignore */}
});
}
schedule(room, aiDelay(room, 2500 + i * 900), () => {
if (room.phase!== 'discuss' ||!ai.alive || ai.ready) return;
try { applyAction(room, ai, { type: 'ready'});} catch (e) { /* ignore */}
});
});
} else if (phase === 'vote') {
aliveAI.forEach((ai, i) => {
schedule(room, aiDelay(room, i * 500), () => {
if (room.phase!== 'vote' ||!ai.alive) return;
try { applyAction(room, ai, { type: 'vote', targetId: aiVoteTarget(room, ai)});} catch (e) { /* ignore */}
});
});
}
}

// ---------- 個人化狀態 (嚴格保密) ----------
function actionNeededFor(room, you) {
  if (!you || room.phase === 'lobby' || room.phase === 'ended') return null;
  switch (room.phase) {
    case 'night_guard':
      return (you.alive && you.role === 'guard' && !room.night.guardDone) ? 'guard' : null;
    case 'night_wolf':
      return (you.alive && you.role === 'wolf' && !room.night.wolfVotes[you.id]) ? 'wolfVote' : null;
    case 'night_seer':
      return (you.alive && you.role === 'seer' && !room.night.seerDone) ? 'seerCheck' : null;
    case 'night_witch':
      return (you.alive && you.role === 'witch' && !room.night.witchDone) ? 'witch' : null;
    case 'hunter':
      return room.pendingHunter === you.id ? 'hunter' : null;
    case 'discuss':
      return (you.alive && !you.ready) ? 'ready' : null;
    case 'vote':
      return (you.alive && room.votes[you.id] === undefined) ? 'vote' : null;
    default:
      return null;
  }
}
// 夜晚步驟只對該行動者揭露; 其他人只看到 'night'
function exposedPhase(room, you) {
  if (room.phase.indexOf('night_') !== 0) return room.phase;
  const role = room.phase.slice(6);
  if (you && you.alive && you.role === role) return room.phase;
  return 'night';
}
function publicState(room, you) {
  const ended = room.phase === 'ended';
  const state = {
    roomCode: room.code,
    phase: exposedPhase(room, you),
    day: room.day,
    deadline: room.deadline,
    serverNow: Date.now(),
    hostId: room.hostId,
    winner: room.winner,
    tally: room.tally,
    minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS,
    revote: room.phase === 'vote' ? room.revote : false,
    revoteCandidateSeats: room.phase === 'vote'
      ? room.revoteCandidates.map(id => seatOf(room, byId(room, id))) : [],
    hunterSeat: room.phase === 'hunter' && room.pendingHunter
      ? seatOf(room, byId(room, room.pendingHunter)) : null,
    lastVote: room.lastVote ? {
      day: room.lastVote.day,
      revote: room.lastVote.revote,
      counts: Object.fromEntries(Object.entries(room.lastVote.counts).map(([id, n]) => [seatOf(room, byId(room, id)), n])),
      detail: Object.fromEntries(Object.entries(room.lastVote.detail).map(([v, t]) => [seatOf(room, byId(room, v)), seatOf(room, byId(room, t))])),
    } : null,
    players: room.players.map((p, i) => ({
      id: p.id, seat: i + 1, name: p.name, isAI: p.isAI, alive: p.alive,
      isHost: p.id === room.hostId, wins: p.wins,
      ready: room.phase === 'discuss' ? p.ready : undefined,
      voted: room.phase === 'vote' ? room.votes[p.id] !== undefined : undefined,
      role: ended ? p.role : null,
      deathCause: ended ? p.deathCause : undefined,
    })),
    chat: room.chat.slice(-100),
    log: room.publicLog.slice(-80),
    you: null,
  };
  if (you) {
    const y = {
      id: you.id,
      seat: seatOf(room, you),
      role: room.phase === 'lobby' ? null : you.role,
      alive: you.alive,
      actionNeeded: actionNeededFor(room, you),
      privateLog: (room.privateLogs[you.id] || []).slice(-50),
      ready: you.ready,
      myVoteSeat: room.votes[you.id] && room.votes[you.id] !== 'abstain'
        ? seatOf(room, byId(room, room.votes[you.id])) : (room.votes[you.id] === 'abstain' ? 'abstain' : null),
      lastWordsAvailable: !you.alive && !you.lastWordsUsed && room.phase === 'discuss',
    };
    if (you.role === 'seer' && room.phase !== 'lobby') y.checks = you.checks;
    if (you.role === 'witch' && room.phase !== 'lobby') {
      y.potions = Object.assign({}, you.potions);
      if (room.phase === 'night_witch' && you.alive) {
        y.witchVictimSeat = room.night.wolfTarget
          ? seatOf(room, byId(room, room.night.wolfTarget)) : null;
        y.witchVictimIsSelf = room.night.wolfTarget === you.id;
      }
    }
    if (you.role === 'guard' && room.phase !== 'lobby') {
      y.lastGuardSeat = you.lastGuardId ? seatOf(room, byId(room, you.lastGuardId)) : null;
    }
    if (you.role === 'wolf' && room.phase !== 'lobby') {
      y.pack = room.players.filter(p => p.role === 'wolf')
        .map(p => ({ id: p.id, seat: seatOf(room, p), name: p.name, alive: p.alive }));
      if (room.phase === 'night_wolf') {
        y.wolfVotes = Object.fromEntries(Object.entries(room.night.wolfVotes)
          .map(([v, t]) => [seatOf(room, byId(room, v)), seatOf(room, byId(room, t))]));
      }
    }
    state.you = y;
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
  return async function handler(req, res) {
    try {
      const ip = clientIp(req) || 'unknown';
      if (rateLimited(ip)) return sendJson(res, 429, { error: '請求太頻繁，請稍後再試' });
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      if (req.method === 'GET' && (pathname === '/' || pathname === '')) {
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
          if (room.players.length >= MAX_PLAYERS) return sendJson(res, 400, { error: '房間已滿（最多 ' + MAX_PLAYERS + ' 人）' });
          const p = newPlayer(cleanNickname(body.nickname), false);
          room.players.push(p);
          log(room, p.name + ' 加入了房間');
          return sendJson(res, 200, { playerId: p.id, token: p.token });
        }
        const player = authPlayer(room, body.token || '');
        if (action === 'ai') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以加入 AI', 403);
          if (room.phase !== 'lobby') throw new GameError('遊戲開始後不能加入 AI');
          if (room.players.length >= MAX_PLAYERS) throw new GameError('房間已滿（最多 ' + MAX_PLAYERS + ' 人）');
          const ai = newPlayer(AI_NAMES[room.players.filter(p => p.isAI).length] || 'AI 村民', true);
          room.players.push(ai);
          log(room, ai.name + ' 加入了房間');
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'start') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以開始遊戲', 403);
          if (room.phase !== 'lobby') throw new GameError('遊戲已經開始了');
          if (room.players.length < MIN_PLAYERS) throw new GameError('至少需要 ' + MIN_PLAYERS + ' 位玩家（含 AI）才能開始');
          startGame(room, { timerScale: body.timerScale });
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'action') {
          applyAction(room, player, body);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'rematch') {
          if (player.id !== room.hostId) throw new GameError('只有房主可以重開比賽', 403);
          if (room.phase !== 'ended' && room.phase !== 'lobby') throw new GameError('遊戲進行中不能重開');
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

const server = http.createServer(createHandler());
const PORT = Number(process.env.PORT) || 8793;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('狼人殺線上對戰伺服器啟動: http://' + HOST + ':' + PORT);
  });
}
module.exports = {
  server, createHandler, rooms, newRoom, newPlayer, startGame, rematch,
  applyAction, publicState, postChat, checkWin, resolveDawn, resolveWolfTarget, advanceNight,
  endVote, beginNight, killPlayer, GameError,
  ROLE_SETS, ROLE_NAMES, PHASE_SECONDS, MIN_PLAYERS, MAX_PLAYERS,
};
