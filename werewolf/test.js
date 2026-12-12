// 狼人殺測試: node test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  server, rooms, newRoom, newPlayer, startGame, applyAction, publicState,
  ROLE_SETS,
} = require('./server');

let passed = 0;
function ok(cond, msg) { assert(cond, msg); passed++; console.log('  ✓ ' + msg); }
function throws(fn, pattern, msg) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert(err && pattern.test(err.message), msg + ' (實際: ' + (err && err.message) + ')');
  passed++; console.log('  ✓ ' + msg);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 建立房間並指定身分 (seat 1 = 房主真人, 其餘 AI; 同步測試中 AI 計時器不會觸發)
function setup(roles, opts) {
  opts = opts || {};
  const { room } = newRoom('房主');
  while (room.players.length < roles.length) {
    room.players.push(newPlayer('玩家' + (room.players.length + 1), !opts.allHuman));
  }
  startGame(room, { timerScale: 0.02 });
  room.players.forEach((p, i) => {
    p.role = roles[i]; p.alive = true; p.checks = [];
    p.potions = { save: true, poison: true };
    p.lastGuardId = null; p.lastWordsUsed = false; p.ready = false;
    p.deathCause = null;
  });
  room.day = 1; room.winner = null; room.pendingHunter = null;
  room.claims = []; room.voteHistory = []; room.chat = [];
  const { beginNight } = require('./server');
  beginNight(room);
  return room;
}
const P = (room, seat) => room.players[seat - 1];
// 8 人標準配置: 1,2 狼 / 3 預 / 4 女 / 5 獵 / 6 守 / 7,8 民
const R8 = ['wolf','wolf','seer','witch','hunter','guard','villager','villager'];
// 走完一夜: guardSeat 可為 null(跳過需手動逾時, 這裡必給), wolfSeats 兩狼投票, seerSeat, witchAction
function runNight(room, o) {
  const { advanceNight, resolveDawn } = require('./server');
  const guard = room.players.find(p => p.alive && p.role === 'guard');
  if (room.phase === 'night_guard') {
    if (guard && o.guard) applyAction(room, guard, { type: 'guard', targetId: P(room, o.guard).id });
    else advanceNight(room); // 無守衛/守衛已死: 模擬步驟逾時
  }
  const wolves = room.players.filter(p => p.alive && p.role === 'wolf');
  wolves.forEach((w, i) => {
    const targetSeat = o.wolfVotes[Math.min(i, o.wolfVotes.length - 1)];
    if (room.phase === 'night_wolf') applyAction(room, w, { type: 'wolfVote', targetId: P(room, targetSeat).id });
  });
  if (room.phase === 'night_seer') {
    const seer = room.players.find(p => p.alive && p.role === 'seer');
    if (seer && o.seer) applyAction(room, seer, { type: 'seerCheck', targetId: P(room, o.seer).id });
    else advanceNight(room);
  }
  if (room.phase === 'night_witch') {
    const witch = room.players.find(p => p.alive && p.role === 'witch');
    if (!witch) resolveDawn(room);
    else {
      if (o.witch === 'save') applyAction(room, witch, { type: 'witchSave' });
      else if (o.witch && o.witch.poison) applyAction(room, witch, { type: 'witchPoison', targetId: P(room, o.witch.poison).id });
      else applyAction(room, witch, { type: 'witchPass' });
    }
  }
}
function readyAll(room) {
  for (const p of room.players.filter(p => p.alive)) {
    if (room.phase !== 'discuss') break;
    applyAction(room, p, { type: 'ready' });
  }
}
function voteAll(room, map) {
  for (const p of room.players.filter(p => p.alive)) {
    if (room.phase !== 'vote') break;
    const seat = room.players.indexOf(p) + 1;
    const t = map[seat];
    applyAction(room, p, { type: 'vote', targetId: t === 'abstain' || !t ? 'abstain' : P(room, t).id });
  }
}
function clearAllTimers() {
  for (const room of rooms.values()) room.timers.forEach(clearTimeout);
}

async function main() {
  console.log('== 身分配置 ==');
  const expect = {
    6: { wolf:2, seer:1, witch:1, villager:2 },
    7: { wolf:2, seer:1, witch:1, hunter:1, villager:2 },
    8: { wolf:2, seer:1, witch:1, hunter:1, guard:1, villager:2 },
    9: { wolf:3, seer:1, witch:1, hunter:1, guard:1, villager:2 },
    10:{ wolf:3, seer:1, witch:1, hunter:1, guard:1, villager:3 },
  };
  for (const n of [6,7,8,9,10]) {
    const set = ROLE_SETS[n];
    assert.strictEqual(set.length, n);
    for (const [role, count] of Object.entries(expect[n])) {
      assert.strictEqual(set.filter(r => r === role).length, count, n + '人 ' + role);
    }
    ok(true, n + ' 人身分配置正確');
  }

  console.log('== 夜晚結算矩陣 ==');
  { // 守衛守住
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [7,7], seer: 1, witch: 'pass' });
    ok(P(room,7).alive && room.phase === 'discuss', '守衛守住被襲擊者, 平安夜');
  }
  { // 女巫解藥
    const room = setup(R8);
    runNight(room, { guard: 8, wolfVotes: [7,7], seer: 1, witch: 'save' });
    ok(P(room,7).alive && !P(room,4).potions.save, '女巫解藥救人且解藥消耗');
    throws(() => applyAction(room, P(room,4), { type:'witchPoison', targetId: P(room,1).id }),
      /不是女巫行動時間/, '同一晚用解藥後不能再用毒藥');
  }
  { // 同守同救死亡
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [7,7], seer: 1, witch: 'save' });
    ok(!P(room,7).alive && P(room,7).deathCause === 'wolf', '同守同救: 被襲擊者死亡');
  }
  { // 毒藥無視守護
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [7,7], seer: 1, witch: { poison: 8 } });
    ok(P(room,7).alive && !P(room,8).alive && P(room,8).deathCause === 'poison', '毒藥毒死目標, 守護者存活');
    const room2 = setup(R8);
    runNight(room2, { guard: 8, wolfVotes: [7,7], seer: 1, witch: { poison: 8 } });
    ok(!P(room2,8).alive && P(room2,8).deathCause === 'poison', '毒藥無視守衛守護');
  }
  { // 獵人被狼殺可開槍
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [5,5], seer: 1, witch: 'pass' });
    ok(!P(room,5).alive && room.phase === 'hunter', '獵人被狼人殺害進入開槍階段');
    applyAction(room, P(room,5), { type:'hunterShoot', targetId: P(room,1).id });
    ok(!P(room,1).alive && room.phase === 'discuss', '獵人開槍帶走狼人後進入討論');
  }
  { // 獵人被毒不能開槍
    const room = setup(R8);
    runNight(room, { guard: 8, wolfVotes: [7,7], seer: 1, witch: { poison: 5 } });
    ok(!P(room,5).alive && room.phase === 'discuss', '獵人被毒死不能開槍');
  }
  { // 預言家查驗結果
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [8,8], seer: 1, witch: 'pass' });
    const seer = P(room,3);
    ok(seer.checks.length === 1 && seer.checks[0].result === 'wolf', '預言家查驗狼人結果正確');
    const room2 = setup(R8);
    runNight(room2, { guard: 7, wolfVotes: [8,8], seer: 7, witch: 'pass' });
    ok(P(room2,3).checks[0].result === 'good', '預言家查驗好人結果正確');
  }
  { // 女巫不能自救 + 解藥只能用一次
    const room = setup(R8);
    applyAction(room, P(room,6), { type:'guard', targetId: P(room,7).id });
    applyAction(room, P(room,1), { type:'wolfVote', targetId: P(room,4).id });
    applyAction(room, P(room,2), { type:'wolfVote', targetId: P(room,4).id });
    applyAction(room, P(room,3), { type:'seerCheck', targetId: P(room,1).id });
    throws(() => applyAction(room, P(room,4), { type:'witchSave' }), /不能用解藥救自己/, '女巫不能自救');
    applyAction(room, P(room,4), { type:'witchPass' });
    ok(!P(room,4).alive, '女巫不自救被狼人殺害');

    const room2 = setup(R8);
    runNight(room2, { guard: 8, wolfVotes: [7,7], seer: 1, witch: 'save' });
    readyAll(room2);
    voteAll(room2, {}); // 全棄票 -> 夜晚2
    ok(room2.phase === 'night_guard' && room2.day === 2, '全棄票無人放逐, 進入第 2 夜');
    applyAction(room2, P(room2,6), { type:'guard', targetId: P(room2,7).id });
    applyAction(room2, P(room2,1), { type:'wolfVote', targetId: P(room2,8).id });
    applyAction(room2, P(room2,2), { type:'wolfVote', targetId: P(room2,8).id });
    applyAction(room2, P(room2,3), { type:'seerCheck', targetId: P(room2,2).id });
    throws(() => applyAction(room2, P(room2,4), { type:'witchSave' }), /解藥已經用過/, '解藥只能使用一次');
    applyAction(room2, P(room2,4), { type:'witchPass' });
  }
  { // 守衛不能連守同一人
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [8,8], seer: 1, witch: 'pass' });
    readyAll(room); voteAll(room, {});
    throws(() => applyAction(room, P(room,6), { type:'guard', targetId: P(room,7).id }),
      /不能連續兩晚/, '守衛不能連續兩晚守同一人');
    applyAction(room, P(room,6), { type:'guard', targetId: P(room,6).id });
    ok(room.phase === 'night_wolf', '守衛可以守自己並推進階段');
  }
  { // 狼人投票多數決與平票
    const R9 = ['wolf','wolf','wolf','seer','witch','hunter','guard','villager','villager'];
    const room = setup(R9);
    applyAction(room, P(room,7), { type:'guard', targetId: P(room,7).id });
    applyAction(room, P(room,1), { type:'wolfVote', targetId: P(room,8).id });
    applyAction(room, P(room,2), { type:'wolfVote', targetId: P(room,8).id });
    applyAction(room, P(room,3), { type:'wolfVote', targetId: P(room,9).id });
    ok(room.night.wolfTarget === P(room,8).id, '狼人投票多數決決定襲擊目標');
    const room2 = setup(R9);
    applyAction(room2, P(room2,7), { type:'guard', targetId: P(room2,7).id });
    applyAction(room2, P(room2,1), { type:'wolfVote', targetId: P(room2,8).id });
    applyAction(room2, P(room2,2), { type:'wolfVote', targetId: P(room2,9).id });
    applyAction(room2, P(room2,3), { type:'wolfVote', targetId: P(room2,7).id });
    ok([P(room2,8).id, P(room2,9).id, P(room2,7).id].includes(room2.night.wolfTarget), '狼人平票隨機選一');
    throws(() => { const r3 = setup(R9);
      applyAction(r3, P(r3,7), { type:'guard', targetId: P(r3,7).id });
      applyAction(r3, P(r3,1), { type:'wolfVote', targetId: P(r3,2).id });
    }, /不能襲擊狼人同伴/, '狼人不能襲擊同伴');
  }

  console.log('== 投票 ==');
  { // 多數放逐
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [7,7], seer: 1, witch: 'pass' });
    readyAll(room);
    ok(room.phase === 'vote', '全員準備好進入投票');
    voteAll(room, {1:7,2:7,3:1,4:1,5:1,6:1,7:1,8:2});
    ok(!P(room,1).alive && P(room,1).deathCause === 'exile' && room.phase === 'night_guard' && room.day === 2,
      '多數票放逐狼人, 進入下一夜');
  }
  { // 平票重投, 再平票無人放逐
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [7,7], seer: 1, witch: 'pass' });
    readyAll(room);
    voteAll(room, {1:7,2:7,3:7,4:8,5:8,6:8,7:'abstain',8:'abstain'});
    ok(room.phase === 'vote' && room.revote && room.revoteCandidates.length === 2, '平票進入重新投票');
    throws(() => applyAction(room, P(room,1), { type:'vote', targetId: P(room,3).id }),
      /只能投平票者/, '重新投票只能投平票者');
    voteAll(room, {1:7,2:7,3:8,4:8,5:7,6:8,7:8,8:7});
    ok(P(room,7).alive && P(room,8).alive && room.phase === 'night_guard', '重投仍平票無人放逐');
  }
  { // 獵人被放逐開槍
    const room = setup(R8);
    runNight(room, { guard: 7, wolfVotes: [7,7], seer: 1, witch: 'pass' });
    readyAll(room);
    voteAll(room, {1:5,2:5,3:5,4:5,5:1,6:1,7:1,8:1});
    // 4:4 平票 -> 重投
    ok(room.revote, '獵人與狼人平票先重投');
    voteAll(room, {1:5,2:5,3:5,4:5,5:1,6:5,7:1,8:1});
    ok(!P(room,5).alive && room.phase === 'hunter', '獵人被放逐進入開槍階段');
    applyAction(room, P(room,5), { type:'hunterShoot', targetId: P(room,1).id });
    ok(!P(room,1).alive && room.phase === 'night_guard' && room.day === 2, '獵人開槍後進入下一夜');
  }

  console.log('== 勝負 ==');
  { // 好人勝
    const room = setup(R8);
    P(room,2).alive = false;
    runNight(room, { guard: 7, wolfVotes: [7], seer: 1, witch: 'pass' });
    readyAll(room);
    voteAll(room, {1:7,3:1,4:1,5:1,6:1,7:1,8:1});
    ok(room.phase === 'ended' && room.winner === 'good', '所有狼人出局好人獲勝');
    const st = publicState(room, P(room,7));
    ok(st.players.every(p => p.role), '遊戲結束揭曉所有身分');
    ok(P(room,7).wins === 1 && P(room,1).wins === 0, '勝場計入獲勝陣營');
  }
  { // 狼人勝 (狼 >= 好)
    const room = setup(R8);
    P(room,3).alive = false; P(room,4).alive = false; P(room,5).alive = false;
    runNight(room, { guard: 7, wolfVotes: [7,7], seer: null, witch: 'pass' });
    // 守衛守住 7, 平安夜; 好人剩 6,7,8
    ok(room.phase === 'discuss', '狼人勝前置: 平安夜進入討論');
    readyAll(room);
    voteAll(room, {1:7,2:7,6:7,7:1,8:1});
    ok(room.phase === 'ended' && room.winner === 'wolf', '狼人數 >= 好人數狼人獲勝');
  }

  console.log('== 保密 ==');
  {
    const room = setup(R8);
    applyAction(room, P(room,6), { type:'guard', targetId: P(room,8).id });
    applyAction(room, P(room,1), { type:'wolfVote', targetId: P(room,7).id });
    // 狼人階段: 平民只看到 night, 狼人看到 pack 與投票
    const villagerState = publicState(room, P(room,7));
    ok(villagerState.phase === 'night', '非行動者夜晚只看到 generic night 階段');
    ok(villagerState.you.pack === undefined && villagerState.you.checks === undefined
      && villagerState.you.potions === undefined, '平民狀態不含 pack/checks/potions');
    ok(villagerState.players.every(p => p.role === null), '平民看不到任何人身分');
    const vJson = JSON.stringify(villagerState);
    ok(!/"role":"(wolf|seer|witch|hunter|guard)"/.test(vJson), '平民狀態 JSON 不洩漏他人身分');
    const wolfState = publicState(room, P(room,2));
    ok(wolfState.phase === 'night_wolf' && wolfState.you.pack.length === 2, '狼人看到同伴名單');
    ok(wolfState.you.wolfVotes && Object.keys(wolfState.you.wolfVotes).length === 1, '狼人看到同伴投票');
    applyAction(room, P(room,2), { type:'wolfVote', targetId: P(room,7).id });
    applyAction(room, P(room,3), { type:'seerCheck', targetId: P(room,1).id });
    // 女巫階段
    const witchState = publicState(room, P(room,4));
    ok(witchState.phase === 'night_witch' && witchState.you.witchVictimSeat === 7, '女巫在自己步驟看到被襲擊者');
    const vState2 = publicState(room, P(room,7));
    ok(vState2.you.witchVictimSeat === undefined && vState2.phase === 'night', '他人看不到被襲擊者與女巫步驟');
    const seerState = publicState(room, P(room,3));
    ok(seerState.you.checks.length === 1 && seerState.you.checks[0].result === 'wolf', '預言家看到自己查驗紀錄');
    const guardState = publicState(room, P(room,6));
    ok(guardState.you.lastGuardSeat === 8, '守衛看到自己守護紀錄');
    ok(publicState(room, P(room,7)).you.lastGuardSeat === undefined, '他人看不到守衛紀錄');
    applyAction(room, P(room,4), { type:'witchPass' });
    ok(!P(room,7).alive, '女巫不救被襲擊者死亡');
  }

  console.log('== 聊天限制 ==');
  {
    const room = setup(R8);
    throws(() => applyAction(room, P(room,7), { type:'chat', text:'哈囉' }),
      /只有白天討論/, '夜晚不能聊天');
    runNight(room, { guard: 8, wolfVotes: [7,7], seer: 1, witch: 'pass' });
    ok(!P(room,7).alive && room.phase === 'discuss', '聊天測試前置: 平民死亡進入討論');
    applyAction(room, P(room,7), { type:'chat', text:'我覺得 1 號很可疑，這是我的遺言' });
    ok(room.chat.length === 1 && room.chat[0].lastWords, '死者可以留一句遺言');
    throws(() => applyAction(room, P(room,7), { type:'chat', text:'再說一句' }),
      /只能留一句遺言/, '遺言只能一句');
    applyAction(room, P(room,8), { type:'chat', text:'我是預言家，1 號是狼人！' });
    ok(room.claims.some(c => c.pid === P(room,8).id && c.result === 'wolf'), '公開宣稱被解析記錄');
    throws(() => applyAction(room, P(room,7), { type:'vote', targetId: P(room,1).id }),
      /不是投票時間|已經出局/, '死者不能投票');
  }

  console.log('== 計時器 ==');
  {
    const room = setup(R8, { allHuman: true });
    ok(room.deadline > Date.now(), '階段設有截止時間');
    await sleep(1100); // night_guard 45s * 0.02 = 0.9s
    ok(room.phase === 'night_wolf', '夜晚步驟逾時自動推進');
    clearAllTimers();
  }

  console.log('== 客戶端 ==');
  {
    const html = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
    ok(html.includes('狼人殺'), 'client.html 含標題');
    const m = html.match(/<script>([\s\S]*)<\/script>/);
    new vm.Script(m[1]);
    ok(true, 'client 內嵌 JS 語法正確');
    ok(html.includes("api('api/rooms'") && !/fetch\('\//.test(html), 'client 使用相對路徑 fetch');
  }

  console.log('== API 完整對局 (1 真人 + 7 AI) ==');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function req(method, urlPath, body) {
    const res = await fetch(base + urlPath, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(method + ' ' + urlPath + ' -> ' + res.status + ' ' + (data.error || ''));
    return data;
  }
  {
    const home = await (await fetch(base + '/')).text();
    ok(home.includes('狼人殺'), 'GET / 回傳遊戲頁面');
    const health = await req('GET', '/api/health');
    ok(health.ok, 'GET /api/health 正常');
    const created = await req('POST', '/api/rooms', { nickname: '真人玩家' });
    const code = created.roomCode, token = created.token;
    for (let i = 0; i < 7; i++) await req('POST', '/api/rooms/' + code + '/ai', { token });
    await req('POST', '/api/rooms/' + code + '/start', { token, timerScale: 0.02 });
    let st = null, chatted = false, actions = 0;
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      st = await req('GET', '/api/rooms/' + code + '/state?token=' + token);
      if (st.phase === 'ended') break;
      const need = st.you.actionNeeded;
      const aliveOthers = st.players.filter(p => p.alive && p.seat !== st.you.seat);
      const pickSeat = list => list[Math.floor(Math.random() * list.length)];
      try {
        if (need === 'guard') {
          const cands = st.players.filter(p => p.alive && p.seat !== st.you.lastGuardSeat);
          await req('POST', '/api/rooms/' + code + '/action', { token, type:'guard', targetId: pickSeat(cands).id });
          actions++;
        } else if (need === 'wolfVote') {
          const pack = new Set(st.you.pack.map(p => p.seat));
          const cands = aliveOthers.filter(p => !pack.has(p.seat));
          await req('POST', '/api/rooms/' + code + '/action', { token, type:'wolfVote', targetId: pickSeat(cands).id });
          actions++;
        } else if (need === 'seerCheck') {
          const checked = new Set((st.you.checks || []).map(c => c.seat));
          const cands = aliveOthers.filter(p => !checked.has(p.seat));
          if (cands.length) {
            await req('POST', '/api/rooms/' + code + '/action', { token, type:'seerCheck', targetId: pickSeat(cands).id });
            actions++;
          }
        } else if (need === 'witch') {
          await req('POST', '/api/rooms/' + code + '/action', { token, type:'witchPass' });
          actions++;
        } else if (need === 'hunter') {
          await req('POST', '/api/rooms/' + code + '/action', { token, type:'hunterShoot', targetId: pickSeat(aliveOthers).id });
          actions++;
        } else if (st.phase === 'discuss' && st.you.alive) {
          if (!chatted) {
            await req('POST', '/api/rooms/' + code + '/action', { token, type:'chat', text:'大家好，我是好人，一起找狼！' });
            chatted = true;
          }
          if (need === 'ready') {
            await req('POST', '/api/rooms/' + code + '/action', { token, type:'ready' });
            actions++;
          }
        } else if (need === 'vote') {
          let cands = aliveOthers;
          if (st.revote) cands = cands.filter(p => st.revoteCandidateSeats.includes(p.seat));
          await req('POST', '/api/rooms/' + code + '/action',
            { token, type:'vote', targetId: cands.length ? pickSeat(cands).id : 'abstain' });
          actions++;
        }
      } catch (e) {
        // 階段剛切換造成的競態錯誤可忽略, 下一輪輪詢再處理
        if (!/不是|已經|不能|找不到/.test(e.message)) throw e;
      }
      await sleep(120);
    }
    ok(st && st.phase === 'ended', '完整對局結束 (真人行動 ' + actions + ' 次)');
    ok(st.winner === 'good' || st.winner === 'wolf', '產生獲勝陣營: ' + st.winner);
    ok(st.players.every(p => p.role), '結束後揭曉所有身分');
    ok(st.chat.length > 0, 'AI 有在討論階段發言 (' + st.chat.length + ' 則)');
    // rematch 回大廳保留勝場
    await req('POST', '/api/rooms/' + code + '/rematch', { token });
    const lobby = await req('GET', '/api/rooms/' + code + '/state?token=' + token);
    ok(lobby.phase === 'lobby' && lobby.tally.good + lobby.tally.wolf === 1, 'rematch 回大廳且保留戰績');
  }
  server.close();
  clearAllTimers();
  console.log('\n全部通過: ' + passed + ' 項斷言');
}

main().then(() => process.exit(0)).catch(e => {
  console.error('\n測試失敗:', e);
  clearAllTimers();
  try { server.close(); } catch (_) {}
  process.exit(1);
});
