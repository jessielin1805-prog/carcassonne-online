// 髒小豬 測試: 規則單元測試 + API 完整比賽 (1 真人隨機合法出牌 + 2 AI, 3 回合)
// 執行: node test.js
'use strict';
process.env.AI_DELAY_MS = '5';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const G = require('./server.js');

let passed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; throw e; }
}

// 建立全真人房間並開局, 之後各測試自行擺盤
function freshRoom(n) {
  G.rooms.clear(); // 避免撞到房間數量上限
  const { room } = G.newRoom('甲');
  const names = ['乙', '丙', '丁'];
  for (let i = 1; i < n; i++) room.players.push(G.newPlayer(names[i - 1], false));
  G.startMatch(room);
  // 擺盤基準: 牌堆全是泥巴澡 (方便抽牌), 棄牌清空, 甲先手
  room.deck = Array(40).fill('mud');
  room.discard = [];
  room.currentIdx = 0;
  room.phase = 'playing';
  room.players.forEach(p => { p.hand = []; p.pigs.forEach(pg => { pg.dirty = pg.barn = pg.lock = pg.rod = false; }); });
  return room;
}
function give(room, idx, hand) { room.players[idx].hand = hand.slice(); }

console.log('牌組與設置');
ok('行動牌組 54 張, 組成正確', () => {
  const deck = G.buildDeck();
  assert.strictEqual(deck.length, 54);
  const counts = {};
  deck.forEach(k => counts[k] = (counts[k] || 0) + 1);
  assert.deepStrictEqual(counts, { mud: 21, farmer: 8, rain: 4, barn: 9, lightning: 4, rod: 4, lock: 4 });
});
ok('小豬數: 2人5隻 / 3人4隻 / 4人3隻, 手牌3張, 全乾淨, 牌守恆', () => {
  for (const [n, pigs] of [[2, 5], [3, 4], [4, 3]]) {
    const { room } = G.newRoom('甲');
    for (let i = 1; i < n; i++) room.players.push(G.newPlayer('玩家' + i, false));
    G.startMatch(room);
    room.players.forEach(p => {
      assert.strictEqual(p.pigs.length, pigs);
      assert.strictEqual(p.hand.length, 3);
      assert.ok(p.pigs.every(pg => !pg.dirty && !pg.barn && !pg.lock && !pg.rod));
    });
    assert.strictEqual(G.countActionCards(room), 54);
  }
});

console.log('各牌效果與合法性');
ok('泥巴澡: 自己乾淨小豬變髒, 抽牌補回3張, 換人', () => {
  const room = freshRoom(2); give(room, 0, ['mud', 'rain', 'barn']);
  G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 2 });
  assert.strictEqual(room.players[0].pigs[2].dirty, true);
  assert.strictEqual(room.players[0].hand.length, 3);
  assert.strictEqual(room.currentIdx, 1);
});
ok('泥巴澡: 不能用在已髒小豬或別人的小豬', () => {
  const room = freshRoom(2); give(room, 0, ['mud', 'rain', 'barn']);
  room.players[0].pigs[0].dirty = true;
  assert.throws(() => G.applyPlay(room, room.players[0], 0,
    { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 0 }));
  assert.throws(() => G.applyPlay(room, room.players[0], 0,
    { mode: 'play', targetPlayerId: room.players[1].id, targetPigIndex: 1 }));
});
ok('農夫: 洗別人髒小豬; 只有豬舍擋不住; 鎖住豬舍擋得住', () => {
  let room = freshRoom(2); give(room, 0, ['farmer', 'rain', 'barn']);
  room.players[1].pigs[1].dirty = true; room.players[1].pigs[1].barn = true;
  G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[1].id, targetPigIndex: 1 });
  assert.strictEqual(room.players[1].pigs[1].dirty, false, '豬舍 alone 不擋農夫');

  room = freshRoom(2); give(room, 0, ['farmer', 'rain', 'barn']);
  const pg = room.players[1].pigs[0]; pg.dirty = pg.barn = pg.lock = true;
  assert.strictEqual(G.legalTargets(room, room.players[0], 'farmer').length, 0);
  assert.throws(() => G.applyPlay(room, room.players[0], 0,
    { mode: 'play', targetPlayerId: room.players[1].id, targetPigIndex: 0 }));
  assert.strictEqual(pg.dirty, true);
});
ok('下雨: 沒豬舍的髒小豬全沖乾淨 (含自己), 有豬舍的沒事', () => {
  const room = freshRoom(3); give(room, 0, ['rain', 'mud', 'barn']);
  room.players[0].pigs[0].dirty = true;                                  // 自己沒豬舍 -> 沖掉
  room.players[0].pigs[1].dirty = true; room.players[0].pigs[1].barn = true; // 自己有豬舍 -> 保留
  room.players[1].pigs[0].dirty = true;                                  // 別人沒豬舍 -> 沖掉
  room.players[2].pigs[0].dirty = true; room.players[2].pigs[0].barn = true; // 別人有豬舍 -> 保留
  G.applyPlay(room, room.players[0], 0, { mode: 'play' });
  assert.strictEqual(room.players[0].pigs[0].dirty, false);
  assert.strictEqual(room.players[0].pigs[1].dirty, true);
  assert.strictEqual(room.players[1].pigs[0].dirty, false);
  assert.strictEqual(room.players[2].pigs[0].dirty, true);
});
ok('豬舍: 蓋在自己小豬上 (乾淨也可), 已有豬舍不能再蓋', () => {
  const room = freshRoom(2); give(room, 0, ['barn', 'barn', 'mud']);
  G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 0 });
  assert.strictEqual(room.players[0].pigs[0].barn, true);
  assert.ok(!room.discard.includes('barn'), '豬舍牌附著在小豬身上, 不進棄牌');
  room.currentIdx = 0; give(room, 0, ['barn', 'mud', 'mud']);
  assert.throws(() => G.applyPlay(room, room.players[0], 0,
    { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 0 }));
});
ok('打雷: 劈壞別人豬舍, 鎖一起掉進棄牌', () => {
  const room = freshRoom(2); give(room, 0, ['lightning', 'mud', 'mud']);
  const pg = room.players[1].pigs[2]; pg.dirty = pg.barn = pg.lock = true;
  G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[1].id, targetPigIndex: 2 });
  assert.strictEqual(pg.barn, false); assert.strictEqual(pg.lock, false);
  assert.strictEqual(pg.dirty, true, '小豬本身還是髒的');
  assert.ok(room.discard.includes('barn') && room.discard.includes('lock') && room.discard.includes('lightning'));
});
ok('避雷針: 需先有豬舍; 裝了之後打雷劈不壞', () => {
  const room = freshRoom(2); give(room, 0, ['rod', 'mud', 'mud']);
  assert.throws(() => G.applyPlay(room, room.players[0], 0,
    { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 0 }), '沒豬舍不能裝避雷針');
  room.players[0].pigs[0].barn = true;
  G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 0 });
  assert.strictEqual(room.players[0].pigs[0].rod, true);
  // 乙打雷劈甲的避雷針豬舍 -> 不合法
  give(room, 1, ['lightning', 'mud', 'mud']);
  assert.strictEqual(G.legalTargets(room, room.players[1], 'lightning').length, 0);
  assert.throws(() => G.applyPlay(room, room.players[1], 0,
    { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 0 }));
});
ok('鎖住豬舍: 必須髒+有豬舍; 成功後農夫洗不到', () => {
  const room = freshRoom(2); give(room, 0, ['lock', 'mud', 'mud']);
  room.players[0].pigs[0].barn = true; // 乾淨+豬舍
  room.players[0].pigs[1].dirty = true; // 髒+沒豬舍
  assert.strictEqual(G.legalTargets(room, room.players[0], 'lock').length, 0);
  room.players[0].pigs[0].dirty = true; // 髒+豬舍
  G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 0 });
  assert.strictEqual(room.players[0].pigs[0].lock, true);
});

console.log('亮牌換牌 / 勝負 / 計分');
ok('三張都不能出 -> 亮牌全棄重抽3張; 有能出的牌時不准換', () => {
  const room = freshRoom(2);
  give(room, 0, ['lock', 'rod', 'lightning']); // 全場沒豬舍、沒髒豬 -> 三張都不能出
  assert.strictEqual(G.canRevealRedraw(room, room.players[0]), true);
  G.applyRedraw(room, room.players[0]);
  assert.strictEqual(room.players[0].hand.length, 3);
  assert.deepStrictEqual(room.discard.slice().sort(), ['lightning', 'lock', 'rod']);
  assert.strictEqual(room.currentIdx, 1, '換牌結束回合');

  const room2 = freshRoom(2);
  give(room2, 0, ['mud', 'rod', 'lightning']); // 泥巴澡能出
  assert.strictEqual(G.canRevealRedraw(room2, room2.players[0]), false);
  assert.throws(() => G.applyRedraw(room2, room2.players[0]));
});
ok('棄牌: 棄1抽1換人', () => {
  const room = freshRoom(2); give(room, 0, ['rain', 'mud', 'mud']);
  G.applyPlay(room, room.players[0], 0, { mode: 'discard' });
  assert.deepStrictEqual(room.discard, ['rain']);
  assert.strictEqual(room.players[0].hand.length, 3);
  assert.strictEqual(room.currentIdx, 1);
});
ok('全部小豬變髒立即獲勝; 勝者+5, 其他人每隻髒小豬+1', () => {
  const room = freshRoom(3); give(room, 0, ['mud', 'rain', 'barn']);
  room.players[0].pigs.forEach((pg, i) => pg.dirty = i < 3); // 3/4 髒
  room.players[1].pigs[0].dirty = room.players[1].pigs[1].dirty = true; // 乙 2 隻髒
  room.players[2].pigs[0].dirty = true; // 丙 1 隻髒
  const r = G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 3 });
  assert.strictEqual(r.roundWon, true);
  assert.strictEqual(room.phase, 'roundEnd');
  assert.strictEqual(room.players[0].score, 5);
  assert.strictEqual(room.players[1].score, 2);
  assert.strictEqual(room.players[2].score, 1);
});
ok('第3回合獲勝 -> 比賽結束', () => {
  const room = freshRoom(2); room.round = 3; give(room, 0, ['mud', 'rain', 'barn']);
  room.players[0].pigs.forEach((pg, i) => pg.dirty = i < 4);
  G.applyPlay(room, room.players[0], 0, { mode: 'play', targetPlayerId: room.players[0].id, targetPigIndex: 4 });
  assert.strictEqual(room.phase, 'finished');
});
ok('牌堆抽完洗回棄牌', () => {
  const room = freshRoom(2); give(room, 0, ['mud', 'rain', 'barn']);
  room.deck = []; room.discard = ['farmer', 'rain', 'barn', 'lock'];
  G.applyPlay(room, room.players[0], 1, { mode: 'discard' }); // 棄 rain 後抽牌觸發洗牌
  assert.strictEqual(room.players[0].hand.length, 3);
  assert.strictEqual(room.deck.length + room.discard.length, 4);
});
ok('AI 選牌永遠合法 (隨機局面 200 次)', () => {
  for (let t = 0; t < 200; t++) {
    const room = freshRoom(3);
    room.players.forEach(p => {
      p.hand = Array.from({ length: 3 }, () => G.buildDeck()[0]);
      p.pigs.forEach(pg => {
        pg.dirty = Math.random() < 0.5;
        pg.barn = Math.random() < 0.4;
        pg.lock = pg.barn && pg.dirty && Math.random() < 0.5;
        pg.rod = pg.barn && Math.random() < 0.4;
      });
    });
    room.currentIdx = 0;
    const move = G.aiChoose(room, room.players[0]);
    if (move.redraw) G.applyRedraw(room, room.players[0]);
    else G.applyPlay(room, room.players[0], move.cardIndex, move.opts); // 不合法會 throw
  }
});

console.log('客戶端');
ok('client.html 內嵌 JS 語法正確, 使用相對路徑 fetch', () => {
  const html = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, '找不到 script');
  new Function(m[1]); // 語法檢查
  assert.ok(!/fetch\(\s*['"]\//.test(html) && !/['"]\/api\//.test(html), '不應使用絕對 /api 路徑');
  assert.ok(html.includes("'api/rooms"), '應使用相對 api/rooms 路徑');
});

console.log('API 完整比賽 (1 真人隨機合法 + 2 AI, 3 回合)');
(async () => {
  const server = require('http').createServer(G.createHandler());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function post(p, body) {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json();
    if (!r.ok) throw new Error(p + ' -> ' + r.status + ' ' + j.error);
    return j;
  }
  try {
    // smoke: GET /
    const home = await (await fetch(base + '/')).text();
    assert.ok(home.includes('髒小豬'), '首頁應包含遊戲標題');
    console.log('  ✓ smoke: GET / 正常');

    const created = await post('/api/rooms', { nickname: '真人玩家' });
    const code = created.roomCode, token = created.token;
    await post('/api/rooms/' + code + '/ai', { token });
    await post('/api/rooms/' + code + '/ai', { token });
    await post('/api/rooms/' + code + '/start', { token });

    let turns = 0, roundsSeen = new Set();
    for (let step = 0; step < 4000; step++) {
      const st = await (await fetch(base + '/api/rooms/' + code + '/state?token=' + token)).json();
      roundsSeen.add(st.round);
      // 牌守恆: 54 張行動牌 = 牌堆+手牌+棄牌+附著豬舍/鎖/避雷針
      assert.strictEqual(G.countActionCards(G.rooms.get(code)), 54, '行動牌守恆被破壞');
      if (st.phase === 'finished') {
        assert.strictEqual(roundsSeen.size, 3, '應打滿 3 回合');
        const total = st.players.reduce((s, p) => s + p.score, 0);
        assert.ok(total >= 15, '3 回合勝者分數合計至少 15, 實際 ' + total);
        console.log('  ✓ 完整比賽結束, 總分: ' + st.players.map(p => p.name + '=' + p.score).join(', ') +
          ' (真人出牌 ' + turns + ' 次)');
        passed++;
        break;
      }
      if (st.phase === 'roundEnd') { await post('/api/rooms/' + code + '/next-round', { token }); continue; }
      if (st.phase !== 'playing' || !st.you.isCurrent) { await sleep(25); continue; }
      // 真人隨機合法出牌
      turns++;
      if (st.you.canRevealRedraw && Math.random() < 0.7) {
        await post('/api/rooms/' + code + '/redraw', { token }); continue;
      }
      const playable = st.you.hand.map((k, i) => i).filter(i => st.you.legalTargets[i].length > 0);
      if (!playable.length || Math.random() < 0.12) {
        await post('/api/rooms/' + code + '/play', { token, cardIndex: Math.floor(Math.random() * 3), mode: 'discard' });
      } else {
        const i = playable[Math.floor(Math.random() * playable.length)];
        const targets = st.you.legalTargets[i];
        const t = targets[Math.floor(Math.random() * targets.length)];
        await post('/api/rooms/' + code + '/play', {
          token, cardIndex: i, mode: 'play',
          targetPlayerId: t.global ? null : t.playerId,
          targetPigIndex: t.global ? null : t.pigIndex,
        });
      }
      if (step === 3999) throw new Error('比賽未在步數上限內結束');
    }
    // rematch 回大廳
    await post('/api/rooms/' + code + '/rematch', { token });
    const st2 = await (await fetch(base + '/api/rooms/' + code + '/state?token=' + token)).json();
    assert.strictEqual(st2.phase, 'lobby');
    assert.ok(st2.players.every(p => p.score === 0));
    console.log('  ✓ rematch 回到大廳且分數歸零');
    passed++;
    console.log('\n全部通過 (' + passed + ' 項)');
  } catch (e) {
    console.error('  ✗ API 測試失敗: ' + e.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
})();
