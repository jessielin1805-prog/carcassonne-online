// 璀璨寶石線上對戰測試 — node test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const S = require('./server.js');

let passed = 0;
function ok(name, fn) {
  return Promise.resolve().then(fn).then(() => { passed++; console.log('  ✓ ' + name); });
}
function throws(fn, pattern) {
  assert.throws(fn, e => e instanceof S.GameError && (!pattern || pattern.test(e.message)));
}
function makeRoom(n) {
  const { room, player } = S.newRoom('測試員');
  for (let i = 1; i < n; i++) room.players.push(S.newPlayer('玩家' + (i + 1), false));
  S.startGame(room);
  room.nobles = []; // 單元測試預設隔離貴族, 貴族測試再自行放入
  return { room, players: room.players, host: player };
}
function tokenConservation(room, perColor) {
  for (const c of S.COLORS) {
    const total = room.supply[c] + room.players.reduce((s, p) => s + p.tokens[c], 0);
    assert.strictEqual(total, perColor, c + ' 籌碼守恆');
  }
  const gold = room.supply.gold + room.players.reduce((s, p) => s + p.tokens.gold, 0);
  assert.strictEqual(gold, 5, '黃金守恆');
}

async function main() {
  console.log('璀璨寶石測試');

  await ok('牌組組成 40/30/20、獎勵色平衡、聲望分布、費用範圍', () => {
    const decks = S.buildDecks();
    assert.strictEqual(decks[1].length, 40);
    assert.strictEqual(decks[2].length, 30);
    assert.strictEqual(decks[3].length, 20);
    const expectBonus = { 1: 8, 2: 6, 3: 4 };
    const expectPrestige = {
      1: { 0: 35, 1: 5 },
      2: { 1: 15, 2: 10, 3: 5 },
      3: { 3: 5, 4: 10, 5: 5 },
    };
    const costRange = { 1: [3, 5], 2: [5, 8], 3: [8, 14] };
    for (const tier of [1, 2, 3]) {
      for (const c of S.COLORS)
        assert.strictEqual(decks[tier].filter(x => x.bonus === c).length, expectBonus[tier], 'T' + tier + ' ' + c);
      const dist = {};
      for (const card of decks[tier]) {
        dist[card.prestige] = (dist[card.prestige] || 0) + 1;
        const total = Object.values(card.cost).reduce((s, n) => s + n, 0);
        assert.ok(total >= costRange[tier][0] && total <= costRange[tier][1],
          'T' + tier + ' 費用總和 ' + total);
      }
      assert.deepStrictEqual(dist, expectPrestige[tier]);
    }
    const nobles = S.buildNobles();
    assert.strictEqual(nobles.length, 10);
    assert.ok(nobles.every(n => n.prestige === 3));
    assert.strictEqual(nobles.filter(n => Object.values(n.req).join() === '4,4').length, 5);
    assert.strictEqual(nobles.filter(n => Object.values(n.req).join() === '3,3,3').length, 5);
  });

  await ok('開局設置: 籌碼/貴族/市場依人數', () => {
    const expect = { 2: [4, 3], 3: [5, 4], 4: [7, 5] };
    for (const n of [2, 3, 4]) {
      const { room } = S.newRoom('開局');
      for (let i = 1; i < n; i++) room.players.push(S.newPlayer('P' + i, true));
      S.startGame(room);
      for (const c of S.COLORS) assert.strictEqual(room.supply[c], expect[n][0]);
      assert.strictEqual(room.supply.gold, 5);
      assert.strictEqual(room.nobles.length, expect[n][1]);
      for (const tier of [1, 2, 3]) {
        assert.strictEqual(room.market[tier].length, 4);
        assert.strictEqual(room.decks[tier].length, [36, 26, 16][tier - 1]);
      }
      tokenConservation(room, expect[n][0]);
    }
  });

  await ok('拿 3 種不同: 合法與非法', () => {
    const { room, players } = makeRoom(3);
    throws(() => S.applyAction(room, players[0], { type: 'take', colors: ['white', 'blue'] }), /必須拿 3 種/);
    throws(() => S.applyAction(room, players[0], { type: 'take', colors: ['white', 'white', 'blue'] }), /不能重複/);
    throws(() => S.applyAction(room, players[0], { type: 'take', colors: ['white', 'blue', 'gold'] }), /不正確/);
    throws(() => S.applyAction(room, players[1], { type: 'take', colors: ['white', 'blue', 'green'] }), /還沒輪到你/);
    S.applyAction(room, players[0], { type: 'take', colors: ['white', 'blue', 'green'] });
    assert.strictEqual(players[0].tokens.white, 1);
    assert.strictEqual(room.supply.white, 4);
    assert.strictEqual(room.turnIdx, 1);
    // 供應只剩 2 種時拿 2 種
    room.turnIdx = 0;
    room.supply = { white: 1, blue: 1, green: 0, red: 0, black: 0, gold: 5 };
    throws(() => S.applyAction(room, players[0], { type: 'take', colors: ['white'] }), /必須拿 2 種/);
    S.applyAction(room, players[0], { type: 'take', colors: ['white', 'blue'] });
    assert.strictEqual(players[0].tokens.white, 2);
  });

  await ok('拿 2 個同色: 供應 >=4 才合法', () => {
    const { room, players } = makeRoom(2); // 每色 4
    S.applyAction(room, players[0], { type: 'take', colors: ['red', 'red'] });
    assert.strictEqual(players[0].tokens.red, 2);
    assert.strictEqual(room.supply.red, 2);
    room.turnIdx = 0;
    throws(() => S.applyAction(room, players[0], { type: 'take', colors: ['red', 'red'] }), /至少有 4 枚/);
  });

  await ok('保留卡 + 黃金 + 市場補牌 + 上限 3 + 盲抽', () => {
    const { room, players } = makeRoom(3);
    const card = room.market[2][0];
    S.applyAction(room, players[0], { type: 'reserve', tier: 2, index: 0 });
    assert.strictEqual(players[0].reserved[0].id, card.id);
    assert.strictEqual(players[0].tokens.gold, 1);
    assert.strictEqual(room.supply.gold, 4);
    assert.strictEqual(room.market[2].length, 4, '市場補牌');
    assert.strictEqual(room.decks[2].length, 25);
    room.turnIdx = 0;
    S.applyAction(room, players[0], { type: 'reserve', tier: 3, index: -1 }); // 盲抽牌堆頂
    assert.strictEqual(players[0].reserved.length, 2);
    assert.strictEqual(room.decks[3].length, 15);
    room.turnIdx = 0;
    S.applyAction(room, players[0], { type: 'reserve', tier: 1, index: 0 });
    room.turnIdx = 0;
    throws(() => S.applyAction(room, players[0], { type: 'reserve', tier: 1, index: 0 }), /保留區已滿/);
    tokenConservation(room, 5);
  });

  await ok('買卡: 獎勵折扣 + 黃金萬用 + 付款正確 + 補牌', () => {
    const { room, players } = makeRoom(3);
    const p = players[0];
    const card = { id: 'test1', tier: 2, bonus: 'red', prestige: 2, cost: { blue: 3, green: 2 } };
    room.market[2][0] = card;
    p.bonus.blue = 2;               // 藍費用 3-2=1
    p.tokens.blue = 0; p.tokens.green = 1; p.tokens.gold = 2; // 需藍1+綠2, 有綠1+黃金2
    const pay = S.paymentFor(p, card);
    assert.deepStrictEqual(
      { blue: pay.blue, green: pay.green, gold: pay.gold }, { blue: 0, green: 1, gold: 2 });
    const supplyBefore = { ...room.supply };
    S.applyAction(room, p, { type: 'buy', source: 'market', tier: 2, index: 0 });
    assert.strictEqual(p.prestige, 2);
    assert.strictEqual(p.bonus.red, 1);
    assert.strictEqual(p.devCount, 1);
    assert.strictEqual(p.tokens.gold, 0);
    assert.strictEqual(p.tokens.green, 0);
    assert.strictEqual(room.supply.green, supplyBefore.green + 1);
    assert.strictEqual(room.supply.gold, supplyBefore.gold + 2);
    assert.strictEqual(room.market[2].length, 4, '買後補牌');
    // 買不起
    room.turnIdx = 0;
    room.market[3][0] = { id: 'test2', tier: 3, bonus: 'blue', prestige: 5, cost: { red: 7, black: 3 } };
    throws(() => S.applyAction(room, p, { type: 'buy', source: 'market', tier: 3, index: 0 }), /買不起/);
    // 買保留卡
    p.reserved.push({ id: 'test3', tier: 1, bonus: 'white', prestige: 1, cost: { red: 1 } });
    p.tokens.red = 1;
    S.applyAction(room, p, { type: 'buy', source: 'reserved', index: 0 });
    assert.strictEqual(p.reserved.length, 0);
    assert.strictEqual(p.bonus.white, 1);
    assert.strictEqual(p.prestige, 3);
  });

  await ok('籌碼上限 10: 歸還流程', () => {
    const { room, players } = makeRoom(3);
    const p = players[0];
    p.tokens = { white: 3, blue: 3, green: 3, red: 0, black: 0, gold: 0 }; // 9 枚
    S.applyAction(room, p, { type: 'take', colors: ['red', 'black', 'white'] }); // 12 枚
    assert.strictEqual(room.pending.type, 'discard');
    assert.strictEqual(room.pending.excess, 2);
    assert.strictEqual(room.turnIdx, 0, '歸還前回合未結束');
    throws(() => S.applyAction(room, p, { type: 'take', colors: ['red', 'black', 'blue'] }), /歸還/);
    throws(() => S.applyAction(room, p, { type: 'discard', tokens: { white: 1 } }), /剛好歸還 2/);
    throws(() => S.applyAction(room, p, { type: 'discard', tokens: { gold: 2 } }), /沒有那麼多/);
    const supplyWhite = room.supply.white;
    S.applyAction(room, p, { type: 'discard', tokens: { white: 2 } });
    assert.strictEqual(room.pending, null);
    assert.strictEqual(room.supply.white, supplyWhite + 2);
    assert.strictEqual(room.turnIdx, 1, '歸還後換下一位');
  });

  await ok('貴族: 單一自動拜訪 / 多位選擇', () => {
    { // 單一
      const { room, players } = makeRoom(3);
      const p = players[0];
      room.nobles = [
        { id: 'na', prestige: 3, req: { white: 4, blue: 4 } },
        { id: 'nb', prestige: 3, req: { red: 4, black: 4 } },
      ];
      p.bonus.white = 4; p.bonus.blue = 4;
      S.applyAction(room, p, { type: 'take', colors: ['red', 'black', 'green'] });
      assert.strictEqual(p.prestige, 3);
      assert.strictEqual(p.nobles.length, 1);
      assert.strictEqual(room.nobles.length, 1);
      assert.strictEqual(room.turnIdx, 1);
    }
    { // 多位
      const { room, players } = makeRoom(3);
      const p = players[0];
      room.nobles = [
        { id: 'na', prestige: 3, req: { white: 4, blue: 4 } },
        { id: 'nb', prestige: 3, req: { white: 3, blue: 3, green: 3 } },
      ];
      p.bonus.white = 4; p.bonus.blue = 4; p.bonus.green = 3;
      S.applyAction(room, p, { type: 'take', colors: ['red', 'black', 'green'] });
      assert.strictEqual(room.pending.type, 'noble');
      assert.strictEqual(p.prestige, 0, '選擇前尚未加分');
      throws(() => S.applyAction(room, p, { type: 'noble', nobleId: 'nx' }), /不能選擇/);
      S.applyAction(room, p, { type: 'noble', nobleId: 'nb' });
      assert.strictEqual(p.prestige, 3, '只得一位貴族');
      assert.strictEqual(room.nobles.length, 1);
      assert.strictEqual(room.turnIdx, 1);
    }
  });

  await ok('結尾: 15 觸發最後一輪、等回合、平手比發展卡', () => {
    const { room, players } = makeRoom(3);
    players[0].prestige = 14; players[0].devCount = 5;
    players[1].prestige = 15; players[1].devCount = 3;
    room.market[1][0] = { id: 'win1', tier: 1, bonus: 'white', prestige: 1, cost: { red: 1 } };
    players[0].tokens.red = 1;
    S.applyAction(room, players[0], { type: 'buy', source: 'market', tier: 1, index: 0 });
    assert.strictEqual(players[0].prestige, 15);
    assert.strictEqual(room.finalTriggered, true);
    assert.strictEqual(room.phase, 'playing', '還沒打完本輪');
    assert.strictEqual(room.turnIdx, 1);
    S.applyAction(room, players[1], { type: 'take', colors: ['white', 'blue', 'green'] });
    assert.strictEqual(room.phase, 'playing');
    S.applyAction(room, players[2], { type: 'take', colors: ['white', 'blue', 'green'] });
    assert.strictEqual(room.phase, 'finished');
    // 同 15 聲望, players[1] 發展卡 3 < players[0] 的 6, 故 players[1] 勝
    assert.deepStrictEqual(room.winners, [players[1].id]);
    assert.strictEqual(players[1].wins, 1);
  });

  await ok('保留卡保密: 他人只看到張數', () => {
    const { room, players } = makeRoom(3);
    S.applyAction(room, players[0], { type: 'reserve', tier: 3, index: 0 });
    const reservedId = players[0].reserved[0].id;
    const otherView = S.publicState(room, players[1]);
    assert.strictEqual(otherView.players[0].reservedCount, 1);
    assert.strictEqual(otherView.players[0].reserved, undefined);
    assert.ok(!JSON.stringify(otherView).includes(reservedId), '他人狀態不含保留卡 id');
    const ownView = S.publicState(room, players[0]);
    assert.strictEqual(ownView.you.reserved[0].id, reservedId);
  });

  await ok('AI 對 AI 完整對局 + 籌碼守恆', () => {
    const { room } = S.newRoom('觀戰');
    room.players = [0, 1, 2, 3].map(i => S.newPlayer('AI' + i, true));
    room.hostId = room.players[0].id;
    S.startGame(room);
    room.aiDelayMs = 100000; // 測試同步驅動, 避免計時器干擾
    let steps = 0;
    while (room.phase === 'playing' && steps < 3000) {
      assert.ok(S.aiStep(room), 'AI 應能行動');
      steps++;
      if (steps % 25 === 0) tokenConservation(room, 7);
    }
    assert.strictEqual(room.phase, 'finished', 'AI 對局應結束, 步數 ' + steps);
    assert.ok(room.winners.length >= 1);
    const winner = room.players.find(p => p.id === room.winners[0]);
    assert.ok(winner.prestige >= 15, '贏家聲望 ' + winner.prestige);
    tokenConservation(room, 7);
    console.log('    (AI 對局 ' + steps + ' 步, 贏家 ' + winner.name + ' ' + winner.prestige + ' 聲望)');
  });

  await ok('client 語法 + 相對路徑 fetch + 標題', () => {
    const html = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
    assert.ok(html.includes('<title>璀璨寶石線上對戰｜歡樂線上桌遊吧</title>'));
    assert.ok(!html.includes('寶石陣'));
    const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new vm.Script(script); // 語法檢查
    assert.ok(!/fetch\(\s*['"]\//.test(script), '不可用絕對路徑 fetch');
    assert.ok(script.includes("'api/rooms'") || script.includes('"api/rooms"') || script.includes('api/rooms'));
  });

  await ok('API 完整對局: 1 真人(腳本合法行動) + 2 AI 到 15 聲望', async () => {
    const server = require('http').createServer(S.createHandler());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
      const home = await (await fetch(base + '/')).text();
      assert.ok(home.includes('璀璨寶石線上對戰｜歡樂線上桌遊吧'));
      const health = await (await fetch(base + '/api/health')).json();
      assert.strictEqual(health.ok, true);

      const post = async (p, body) => {
        const res = await fetch(base + p, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        assert.strictEqual(res.status, 200, p + ' ' + JSON.stringify(data));
        return data;
      };
      const created = await post('/api/rooms', { nickname: '真人玩家' });
      const { roomCode, token } = created;
      await post('/api/rooms/' + roomCode + '/ai', { token });
      await post('/api/rooms/' + roomCode + '/ai', { token });
      await post('/api/rooms/' + roomCode + '/start', { token });
      const room = S.rooms.get(roomCode);
      room.aiDelayMs = 2; // 加速 AI

      let state = null;
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        state = await (await fetch(base + '/api/rooms/' + roomCode + '/state?token=' + token)).json();
        if (state.phase === 'finished') break;
        if (state.actorId === state.you.id) {
          const me = room.players.find(p => p.id === state.you.id);
          const action = S.aiChoose(room, me); // 腳本以合法策略代打
          await post('/api/rooms/' + roomCode + '/action', { token, ...action });
        } else {
          await new Promise(r => setTimeout(r, 60));
        }
      }
      assert.strictEqual(state.phase, 'finished', 'API 對局應結束');
      assert.ok(state.winners.length >= 1);
      const winner = state.players.find(p => p.id === state.winners[0]);
      assert.ok(winner.prestige >= 15);
      // 籌碼守恆 (3 人每色 5, 黃金 5)
      for (const c of S.COLORS) {
        const total = state.supply[c] + state.players.reduce((s, p) => s + p.tokens[c], 0);
        assert.strictEqual(total, 5, c + ' 守恆');
      }
      assert.strictEqual(state.supply.gold + state.players.reduce((s, p) => s + p.tokens.gold, 0), 5);
      console.log('    (API 對局贏家 ' + winner.name + ' ' + winner.prestige + ' 聲望)');
      // rematch 回大廳, 勝場保留
      await post('/api/rooms/' + roomCode + '/rematch', { token });
      const lobby = await (await fetch(base + '/api/rooms/' + roomCode + '/state?token=' + token)).json();
      assert.strictEqual(lobby.phase, 'lobby');
      assert.strictEqual(lobby.players.find(p => p.id === winner.id).wins, winner.wins);
    } finally {
      server.close();
    }
  });

  console.log('\n全部通過: ' + passed + ' 項');
}

main().then(() => process.exit(0)).catch(e => { console.error('\n✗ 測試失敗:', e); process.exit(1); });
