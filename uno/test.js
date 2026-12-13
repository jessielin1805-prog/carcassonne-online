// UNO 線上對戰測試: node test.js
'use strict';
const assert = require('assert');
const http = require('http');
const game = require('./server.js');
const { buildDeck, isPlayable, cardPoints, newRoom, newPlayer, startMatch,
  playCard, drawAction, passAction, declareUno, catchUno, rooms } = game;

let passed = 0;
function ok(cond, msg) {
  assert(cond, msg);
  passed++;
  console.log('  ✓ ' + msg);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let seq = 0;
function C(color, type, value) {
  return { id: 't' + (++seq), color: color || null, type, value: value == null ? null : value };
}
// 建立一場已開始的遊戲, 再手動擺好局面
function setup(nPlayers, opts = {}) {
  const { room, player } = newRoom('測試房主');
  for (let i = 1; i < nPlayers; i++) room.players.push(newPlayer('玩家' + (i + 1), !!opts.ai));
  room.aiDelayMs = 5;
  room.unoWindowMs = opts.unoWindowMs || 60000; // 單元測試預設不逾時
  startMatch(room);
  room.currentIdx = 0;
  room.direction = 1;
  room.drawPhase = null;
  room.pendingUno = null;
  if (room.unoTimer) { clearTimeout(room.unoTimer); room.unoTimer = null; }
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  return room;
}
function setTable(room, top, currentColor) {
  room.discard = [top];
  room.currentColor = currentColor || top.color;
}

async function unitTests() {
  console.log('== 牌組組成 ==');
  const deck = buildDeck();
  ok(deck.length === 108, '牌組共 108 張');
  for (const color of game.COLORS) {
    const ofColor = deck.filter(c => c.color === color);
    ok(ofColor.length === 25, color + ' 共 25 張');
    ok(ofColor.filter(c => c.type === 'number' && c.value === 0).length === 1, color + ' 0 有 1 張');
    for (let v = 1; v <= 9; v++) {
      assert.strictEqual(ofColor.filter(c => c.type === 'number' && c.value === v).length, 2);
    }
    for (const t of ['skip', 'reverse', 'draw2']) {
      assert.strictEqual(ofColor.filter(c => c.type === t).length, 2);
    }
  }
  ok(true, '每色 1-9 各 2 張、功能牌各 2 張');
  ok(deck.filter(c => c.type === 'wild').length === 4, 'Wild x4');
  ok(deck.filter(c => c.type === 'wild4').length === 4, 'Wild Draw Four x4');
  ok(new Set(deck.map(c => c.id)).size === 108, '每張牌 id 唯一');

  console.log('== 出牌合法性 ==');
  const top = C('red', 'number', 5);
  ok(isPlayable(C('red', 'number', 9), top, 'red'), '同色可出');
  ok(isPlayable(C('blue', 'number', 5), top, 'red'), '同數字可出');
  ok(!isPlayable(C('blue', 'number', 9), top, 'red'), '不同色不同數字不可出');
  ok(isPlayable(C(null, 'wild'), top, 'red'), '萬用牌永遠可出');
  ok(isPlayable(C(null, 'wild4'), top, 'red'), '萬用+4 永遠可出');
  const topSkip = C('green', 'skip');
  ok(isPlayable(C('blue', 'skip'), topSkip, 'green'), '同符號可出');
  ok(!isPlayable(C('blue', 'reverse'), topSkip, 'green'), '不同符號不同色不可出');
  // 萬用牌指定顏色後, 以指定色為準
  ok(isPlayable(C('blue', 'number', 3), C(null, 'wild'), 'blue'), '萬用牌指定藍色後藍牌可出');
  ok(!isPlayable(C('red', 'number', 3), C(null, 'wild'), 'blue'), '萬用牌指定藍色後紅牌不可出');

  console.log('== 功能牌效果 ==');
  { // Skip
    const room = setup(4);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'skip'), C('blue', 'number', 1), C('blue', 'number', 2)];
    playCard(room, room.players[0], 0);
    ok(room.currentIdx === 2, 'Skip: 下一位被跳過');
    ok(room.currentColor === 'red', 'Skip 後顏色不變');
  }
  { // Reverse 3 人
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'reverse'), C('blue', 'number', 1), C('blue', 'number', 2)];
    playCard(room, room.players[0], 0);
    ok(room.direction === -1, 'Reverse: 方向反轉');
    ok(room.currentIdx === 2, 'Reverse: 輪到反方向下一位');
  }
  { // Reverse 2 人 = Skip
    const room = setup(2);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'reverse'), C('blue', 'number', 1), C('blue', 'number', 2)];
    playCard(room, room.players[0], 0);
    ok(room.currentIdx === 0, '2 人 Reverse 等同 Skip, 自己再出一次');
  }
  { // Draw Two
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'draw2'), C('blue', 'number', 1), C('blue', 'number', 2)];
    const before = room.players[1].hand.length;
    playCard(room, room.players[0], 0);
    ok(room.players[1].hand.length === before + 2, 'Draw Two: 下一位抽 2 張');
    ok(room.currentIdx === 2, 'Draw Two: 下一位跳過回合');
  }
  { // Wild / Wild Draw Four
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C(null, 'wild'), C('blue', 'number', 1), C('blue', 'number', 2)];
    assert.throws(() => playCard(room, room.players[0], 0), /選擇/);
    ok(true, '萬用牌未選色被拒絕');
    playCard(room, room.players[0], 0, 'green');
    ok(room.currentColor === 'green', '萬用牌指定顏色生效');
    ok(room.currentIdx === 1, '萬用牌後正常輪替');
  }
  {
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C(null, 'wild4'), C('blue', 'number', 1), C('blue', 'number', 2)];
    const before = room.players[1].hand.length;
    playCard(room, room.players[0], 0, 'yellow');
    ok(room.players[1].hand.length === before + 4, 'Wild +4: 下一位抽 4 張');
    ok(room.currentIdx === 2, 'Wild +4: 下一位跳過回合');
    ok(room.currentColor === 'yellow', 'Wild +4 指定顏色生效');
  }
  { // 非法出牌 / 非自己回合
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('blue', 'number', 9), C('blue', 'number', 1)];
    assert.throws(() => playCard(room, room.players[0], 0), /不能出/);
    ok(true, '不合規則的牌被拒絕');
    assert.throws(() => playCard(room, room.players[1], 0), /還沒輪到你/);
    ok(true, '非自己回合出牌被拒絕');
  }

  console.log('== 抽牌後出牌階段 ==');
  {
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('blue', 'number', 9), C('green', 'number', 8)];
    room.deck = [C('blue', 'number', 1), C('red', 'number', 7)]; // pop 取到紅 7
    const res = drawAction(room, room.players[0]);
    ok(res.canPlayDrawn === true, '抽到可出的牌, 進入可出牌階段');
    ok(room.currentIdx === 0, '抽牌後回合還沒結束');
    assert.throws(() => playCard(room, room.players[0], 0), /剛抽到/);
    ok(true, '抽牌後不能出其他手牌');
    const drawnIdx = room.players[0].hand.findIndex(c => c.color === 'red' && c.value === 7);
    playCard(room, room.players[0], drawnIdx);
    ok(room.currentIdx === 1, '打出抽到的牌後輪到下一位');
    ok(room.drawPhase === null, '出牌後 drawPhase 清除');
  }
  {
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('blue', 'number', 9)];
    room.deck = [C('green', 'number', 2)]; // 抽到不能出的
    const res = drawAction(room, room.players[0]);
    ok(res.canPlayDrawn === false, '抽到不能出的牌');
    ok(room.currentIdx === 1, '抽到不能出的牌自動結束回合');
    ok(room.players[0].hand.length === 2, '抽到的牌進手牌');
  }
  {
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('blue', 'number', 9)];
    room.deck = [C('red', 'number', 3)]; // 可出但選擇不出
    drawAction(room, room.players[0]);
    passAction(room, room.players[0]);
    ok(room.currentIdx === 1, '抽牌後可選擇結束回合');
    ok(room.players[0].hand.length === 2, '保留抽到的牌');
    assert.throws(() => passAction(room, room.players[1]), /不能結束回合/);
    ok(true, '未抽牌不能直接結束回合');
  }

  console.log('== UNO 宣告 / 抓包 / 逾時 ==');
  {
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'number', 6), C('blue', 'number', 1)];
    playCard(room, room.players[0], 0);
    ok(room.pendingUno && room.pendingUno.playerId === room.players[0].id, '剩 1 張觸發 pendingUno');
    assert.throws(() => catchUno(room, room.players[0]), /不能抓自己/);
    ok(true, '不能抓自己');
    declareUno(room, room.players[0]);
    ok(room.pendingUno === null, '宣告 UNO 後解除 pending');
    assert.throws(() => catchUno(room, room.players[1]), /沒有人可以抓/);
    ok(true, '宣告後不能再被抓');
    ok(room.players[0].hand.length === 1, '宣告成功不罰抽');
  }
  {
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'number', 6), C('blue', 'number', 1)];
    playCard(room, room.players[0], 0);
    catchUno(room, room.players[1]);
    ok(room.players[0].hand.length === 3, '被抓到沒喊 UNO 罰抽 2 張');
    ok(room.pendingUno === null, '抓包後解除 pending');
  }
  {
    const room = setup(3, { unoWindowMs: 60 });
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'number', 6), C('blue', 'number', 1)];
    playCard(room, room.players[0], 0);
    ok(room.pendingUno !== null, '逾時測試: pending 已建立');
    await sleep(180);
    ok(room.pendingUno === null, '逾時後 pending 解除');
    ok(room.players[0].hand.length === 3, '逾時沒喊 UNO 自動罰抽 2 張');
  }

  console.log('== 計分 ==');
  ok(cardPoints(C('red', 'number', 9)) === 9, '數字牌 = 牌面分');
  ok(cardPoints(C('red', 'skip')) === 20, '功能牌 = 20 分');
  ok(cardPoints(C(null, 'wild')) === 50, '萬用牌 = 50 分');
  ok(cardPoints(C(null, 'wild4')) === 50, '萬用+4 = 50 分');
  {
    const room = setup(3);
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'number', 6)];
    room.players[1].hand = [C('blue', 'number', 9), C('green', 'skip')]; // 9+20=29
    room.players[2].hand = [C(null, 'wild4'), C('yellow', 'number', 0)]; // 50+0=50
    playCard(room, room.players[0], 0);
    ok(room.phase === 'roundEnd', '出完手牌回合結束');
    ok(room.players[0].score === 79, '贏家得到其他人手牌總分 79');
    ok(room.lastRoundPoints === 79, 'lastRoundPoints 正確');
  }
  {
    const room = setup(2);
    room.round = 5;
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'number', 6)];
    room.players[1].hand = [C('blue', 'number', 9)];
    playCard(room, room.players[0], 0);
    ok(room.phase === 'finished', '第 5 回合結束比賽結束');
  }
  {
    const room = setup(2);
    room.players[0].score = 480;
    setTable(room, C('red', 'number', 5));
    room.players[0].hand = [C('red', 'number', 6)];
    room.players[1].hand = [C(null, 'wild')]; // 50 分 -> 530 >= 500
    playCard(room, room.players[0], 0);
    ok(room.phase === 'finished', '先到 500 分比賽結束');
  }

  console.log('== 棄牌堆洗回 ==');
  {
    const room = setup(3);
    room.discard = [C('blue', 'number', 1), C('green', 'number', 2), C('red', 'number', 5)];
    room.currentColor = 'red';
    room.deck = [];
    room.players[0].hand = [C('yellow', 'number', 9)];
    const res = drawAction(room, room.players[0]);
    ok(res.drew === true, '牌堆空時洗回棄牌堆可繼續抽');
    ok(room.discard.length === 1 && room.discard[0].value === 5, '洗牌保留棄牌堆最上面一張');
    ok(room.deck.length === 1, '其餘棄牌洗回牌堆');
  }

  console.log('== 開局設置 ==');
  {
    const room = setup(4);
    ok(room.players.every(p => p.hand.length === 7), '每人發 7 張');
    ok(room.discard.length === 1 && room.discard[0].type === 'number', '第一張翻開的是數字牌');
    ok(room.currentColor === room.discard[0].color, '起始顏色 = 第一張的顏色');
    const total = room.deck.length + room.discard.length +
      room.players.reduce((s, p) => s + p.hand.length, 0);
    ok(total === 108, '開局牌張守恆 108');
  }
  // 清理測試房間計時器
  for (const room of rooms.values()) {
    if (room.aiTimer) clearTimeout(room.aiTimer);
    if (room.unoTimer) clearTimeout(room.unoTimer);
    for (const t of room.extraTimers || []) clearTimeout(t);
  }
  rooms.clear();
}

// ---------- API 完整比賽 ----------
function req(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path, method,
      headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, res => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(buf); } catch { /* html */ }
        resolve({ status: res.statusCode, json, text: buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function apiTest() {
  console.log('== API 完整比賽 (1 真人 + 3 AI) ==');
  const server = http.createServer(game.createHandler());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const home = await req(port, 'GET', '/');
    ok(home.status === 200 && home.text.includes('UNO 線上對戰'), '首頁標題正確');
    const health = await req(port, 'GET', '/api/health');
    ok(health.json && health.json.ok === true, 'health 正常');

    const created = await req(port, 'POST', '/api/rooms', { nickname: '真人玩家' });
    ok(created.status === 200 && created.json.roomCode, '建立房間成功');
    const { roomCode, token } = created.json;
    for (let i = 0; i < 3; i++) {
      const r = await req(port, 'POST', '/api/rooms/' + roomCode + '/ai', { token });
      assert.strictEqual(r.status, 200);
    }
    ok(true, '加入 3 位 AI');
    // 加速 AI 與 UNO 視窗 (真人會即時宣告)
    const room = rooms.get(roomCode);
    room.aiDelayMs = 8;
    room.unoWindowMs = 3000;
    const started = await req(port, 'POST', '/api/rooms/' + roomCode + '/start', { token });
    ok(started.status === 200, '開始遊戲');

    let steps = 0;
    let conservationOk = true;
    const deadline = Date.now() + 110000;
    let finalState = null;
    while (Date.now() < deadline) {
      const st = (await req(port, 'GET', '/api/rooms/' + roomCode + '/state?token=' + token)).json;
      finalState = st;
      const total = st.deckCount + st.discardCount +
        st.players.reduce((s, p) => s + p.handCount, 0);
      if (st.phase === 'playing' && total !== 108) conservationOk = false;
      // 手牌保密: state 只含自己的手牌
      assert(st.you && Array.isArray(st.you.hand));
      assert(st.players.every(p => !('hand' in p)));

      if (st.phase === 'finished') break;
      if (st.phase === 'roundEnd') {
        await req(port, 'POST', '/api/rooms/' + roomCode + '/next-round', { token });
        room.aiDelayMs = 8;
        room.unoWindowMs = 3000;
        continue;
      }
      if (st.phase !== 'playing') { await sleep(30); continue; }

      // UNO 宣告 / 抓包優先處理
      if (st.pendingUno && st.pendingUno.playerId === st.you.playerId) {
        await req(port, 'POST', '/api/rooms/' + roomCode + '/uno', { token });
        continue;
      }
      if (st.pendingUno && st.pendingUno.playerId !== st.you.playerId && Math.random() < 0.5) {
        await req(port, 'POST', '/api/rooms/' + roomCode + '/catch', { token });
        continue;
      }
      if (!st.you.isCurrent) { await sleep(25); continue; }
      steps++;
      const playableIdx = st.you.playable.findIndex(Boolean);
      if (playableIdx >= 0) {
        const card = st.you.hand[playableIdx];
        const body = { token, cardIndex: playableIdx };
        if (card.type === 'wild' || card.type === 'wild4') body.color = 'red';
        const r = await req(port, 'POST', '/api/rooms/' + roomCode + '/play', body);
        assert.strictEqual(r.status, 200, '真人出牌應成功: ' + JSON.stringify(r.json));
      } else if (st.you.canPass) {
        await req(port, 'POST', '/api/rooms/' + roomCode + '/pass', { token });
      } else if (st.you.canDraw) {
        await req(port, 'POST', '/api/rooms/' + roomCode + '/draw', { token });
      } else {
        await sleep(25);
      }
    }
    ok(finalState && finalState.phase === 'finished',
      '完整比賽打到結束 (真人行動 ' + steps + ' 次, 共 ' + (finalState ? finalState.round : '?') + ' 回合)');
    ok(conservationOk, '全程牌張守恆 108');
    const scores = finalState.players.map(p => p.name + ':' + p.score).join(' ');
    console.log('  最終分數 ' + scores);
    ok(finalState.players.some(p => p.score > 0), '有人得分');
    // rematch 回大廳
    const rm = await req(port, 'POST', '/api/rooms/' + roomCode + '/rematch', { token });
    ok(rm.status === 200, 'rematch 成功');
    const st2 = (await req(port, 'GET', '/api/rooms/' + roomCode + '/state?token=' + token)).json;
    ok(st2.phase === 'lobby' && st2.players.every(p => p.score === 0), 'rematch 回到大廳且分數歸零');
  } finally {
    for (const room of rooms.values()) {
      if (room.aiTimer) clearTimeout(room.aiTimer);
      if (room.unoTimer) clearTimeout(room.unoTimer);
      for (const t of room.extraTimers || []) clearTimeout(t);
    }
    server.close();
  }
}

(async () => {
  await unitTests();
  await apiTest();
  console.log('\n全部測試通過 (' + passed + ' 項)');
  process.exit(0);
})().catch(e => {
  console.error('\n測試失敗:', e);
  process.exit(1);
});
