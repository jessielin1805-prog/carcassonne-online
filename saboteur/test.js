// 矮人礦坑伺服器測試: 單元檢查 + API 驅動完整比賽
// 執行: node test.js
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const internals = require('./server.js');

const PORT = 18788;
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(method, path, body) {
  const res = await fetch(BASE + path, { method, headers: {'Content-Type':'application/json'},
    body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// ---------- 單元檢查 (直接用伺服器內部函式) ----------
function unitTests() {
  // 牌組組成
  const deck = internals.buildDeck();
  assert.strictEqual(deck.length, 67, '牌組應為 67 張');
  const count = pred => deck.filter(pred).length;
  assert.strictEqual(count(c => c.kind === 'path' && !c.dead), 30, '一般路徑牌 30');
  assert.strictEqual(count(c => c.kind === 'path' && c.dead), 10, '死路 10');
  assert.strictEqual(count(c => c.kind === 'break'), 9, '破壞工具 9');
  assert.strictEqual(count(c => c.kind === 'repair' && c.tools.length === 1), 6, '單修復 6');
  assert.strictEqual(count(c => c.kind === 'repair' && c.tools.length === 2), 3, '雙修復 3');
  assert.strictEqual(count(c => c.kind === 'rockfall'), 3, '落石 3');
  assert.strictEqual(count(c => c.kind === 'map'), 6, '地圖 6');
  for (const t of ['pickaxe','lantern','cart']) {
    assert.strictEqual(count(c => c.kind === 'break' && c.tool === t), 3, '破壞' + t + ' x3');
  }

  // 身分牌組
  assert.deepStrictEqual(internals.ROLE_DECKS[3], [1,3]);
  assert.deepStrictEqual(internals.ROLE_DECKS[8], [3,6]);

  // 構造房間: 工具損壞者不能放路徑牌; 非法放置被拒; 非回合出牌被拒
  const { room, player: host } = internals.newRoom('單元房主');
  room.players.push(internals.newPlayer('單元玩家2', false));
  room.players.push(internals.newPlayer('單元玩家3', false));
  internals.startMatch(room);
  const cur = room.players[room.currentIdx];
  const other = room.players.find(p => p.id !== cur.id);
  // 非回合出牌
  assert.throws(() => internals.applyPlay(room, other, 0, { type:'discard' }), /還沒輪到你/);
  // 工具損壞不能放路徑
  cur.hand = [internals.pathCard('cross', 0, false)];
  cur.broken.pickaxe = true;
  assert.throws(() => internals.applyPlay(room, cur, 0, { type:'path', x:1, y:0, rotation:0 }), /工具壞了/);
  // 修好後非法位置 (不相鄰) 被拒
  cur.broken.pickaxe = false;
  assert.throws(() => internals.applyPlay(room, cur, 0, { type:'path', x:5, y:5, rotation:0 }), /不能放/);
  // 合法放置成功
  internals.applyPlay(room, cur, 0, { type:'path', x:1, y:0, rotation:0 });
  assert.ok(room.board.has('1,0'), '路徑牌應已放置');
  if (room.aiTimer) clearTimeout(room.aiTimer);
  console.log('單元檢查通過 ✔ (牌組 67 張、身分牌組、工具損壞限制、非法放置/非回合拒絕)');
}

// ---------- API 完整比賽 ----------
function randomLegalAction(state) {
  const you = state.you;
  const hand = you.hand;
  const broken = ['pickaxe','lantern','cart'].some(t => you.broken[t]);
  const options = [];
  hand.forEach((card, i) => {
    if (card.kind === 'path' && !broken) {
      for (const pl of (you.legalPlacements[i] || [])) {
        options.push({ cardIndex: i, action: { type:'path', x:pl.x, y:pl.y, rotation:pl.rotation } });
      }
    } else if (card.kind === 'break') {
      for (const p of state.players) {
        if (p.id !== you.playerId && !p.broken[card.tool]) {
          options.push({ cardIndex: i, action: { type:'break', targetPlayerId:p.id, tool:card.tool } });
        }
      }
    } else if (card.kind === 'repair') {
      for (const p of state.players) {
        for (const t of card.tools) {
          if (p.broken[t]) options.push({ cardIndex: i, action: { type:'repair', targetPlayerId:p.id, tool:t } });
        }
      }
    } else if (card.kind === 'rockfall') {
      for (const c of state.board) {
        if (c.kind === 'path') options.push({ cardIndex: i, action: { type:'rockfall', x:c.x, y:c.y } });
      }
    } else if (card.kind === 'map') {
      for (let g=0; g<3; g++) options.push({ cardIndex: i, action: { type:'map', goalIndex:g } });
    }
    options.push({ cardIndex: i, action: { type:'discard' } });
  });
  return options[Math.floor(Math.random() * options.length)];
}

async function playMatch(label, humanCount, aiCount) {
  const host = (await api('POST', '/api/rooms', { nickname: label + '房主' })).data;
  const code = host.roomCode;
  const humans = [{ playerId: host.playerId, token: host.token }];
  for (let i=1;i<humanCount;i++) {
    const j = (await api('POST', '/api/rooms/' + code + '/join', { nickname: label + '玩家' + (i+1) })).data;
    humans.push({ playerId: j.playerId, token: j.token });
  }
  for (let i=0;i<aiCount;i++) {
    const r = await api('POST', '/api/rooms/' + code + '/ai', { token: host.token });
    assert.strictEqual(r.status, 200, '加入 AI 失敗');
  }
  const total = humanCount + aiCount;
  const start = await api('POST', '/api/rooms/' + code + '/start', { token: host.token });
  assert.strictEqual(start.status, 200, '開始比賽失敗: ' + JSON.stringify(start.data));

  const roundWinners = [];
  let state = null;
  for (let step=0; step<4000; step++) {
    // 找一位真人取得狀態
    let acted = false;
    for (const h of humans) {
      const s = (await api('GET', '/api/rooms/' + code + '/state?token=' + h.token)).data;
      state = s;
      if (s.phase === 'finished') break;
      if (s.phase === 'roundEnd') {
        // 驗證身分數量與計分
        const sabs = s.players.filter(p => p.role === 'saboteur').length;
        const [sabDeck] = internals.ROLE_DECKS[total];
        assert.ok(sabs === sabDeck || sabs === sabDeck - 1,
          '破壞者人數應為 ' + sabDeck + ' 或 ' + (sabDeck-1) + '，實際 ' + sabs);
        assert.ok(s.players.every(p => typeof p.score === 'number'), '分數應為數字');
        roundWinners.push(s.roundWinner);
        const nr = await api('POST', '/api/rooms/' + code + '/next-round', { token: host.token });
        assert.strictEqual(nr.status, 200, '下一回合失敗');
        acted = true;
        break;
      }
      if (s.phase === 'playing' && s.you.isCurrent) {
        // 卡牌守恆檢查
        const boardPaths = s.board.filter(c => c.kind === 'path').length;
        const handTotal = s.players.reduce((sum,p) => sum + p.handCount, 0);
        assert.strictEqual(s.deckCount + handTotal + s.discardCount + boardPaths, 67,
          '卡牌守恆: 牌堆' + s.deckCount + '+手牌' + handTotal + '+棄牌' + s.discardCount + '+棋盤' + boardPaths + ' 應為 67');
        // 私人資訊: 其他玩家手牌不可見 (只有 handCount), 身分未公開
        assert.ok(s.players.every(p => p.role === null), '進行中不應公開身分');
        const move = randomLegalAction(s);
        const r = await api('POST', '/api/rooms/' + code + '/play',
          { token: h.token, cardIndex: move.cardIndex, action: move.action });
        assert.strictEqual(r.status, 200, '合法出牌被拒: ' + JSON.stringify(r.data) + ' move=' + JSON.stringify(move));
        acted = true;
        break;
      }
    }
    if (state && state.phase === 'finished') break;
    if (!acted) await sleep(250); // 等 AI 出牌
  }
  assert.ok(state && state.phase === 'finished', label + ' 比賽應完成，實際階段 ' + (state && state.phase));
  assert.strictEqual(roundWinners.length, 2, '應記錄前兩回合勝方 (第三回合在 finished)');
  const ranked = [...state.players].sort((a,b) => b.score - a.score);
  console.log(label + ' 完成 ✔ ' + total + ' 人 (' + humanCount + ' 真人 + ' + aiCount + ' AI), ' +
    '回合勝方: ' + [...roundWinners, state.roundWinner].join('/') +
    ', 冠軍 ' + ranked[0].name + ' ' + ranked[0].score + ' 分, 全部分數: ' +
    ranked.map(p => p.name + '=' + p.score).join(', '));
  return { code, host };
}

async function main() {
  unitTests();
  const child = spawn('node', ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe',
  });
  child.stderr.on('data', d => process.stderr.write('[server] ' + d));
  try {
    for (let i=0;i<50;i++) {
      try { const r = await api('GET', '/api/health'); if (r.status === 200) break; } catch {}
      await sleep(200);
    }
    // 情境 1: 2 真人 + 2 AI (4 人)
    const m1 = await playMatch('情境一', 2, 2);
    // 非回合出牌與非法放置 (API 層) — 重開一場驗證
    await api('POST', '/api/rooms/' + m1.code + '/rematch', { token: m1.host.token });
    await api('POST', '/api/rooms/' + m1.code + '/start', { token: m1.host.token });
    const s = (await api('GET', '/api/rooms/' + m1.code + '/state?token=' + m1.host.token)).data;
    if (!s.you.isCurrent) {
      const r = await api('POST', '/api/rooms/' + m1.code + '/play',
        { token: m1.host.token, cardIndex: 0, action: { type:'discard' } });
      assert.strictEqual(r.status, 403, '非回合出牌應被拒 (403)，實際 ' + r.status);
      console.log('API 非回合出牌拒絕 ✔');
    }
    // 情境 2: 1 真人 + 5 AI (6 人)
    await playMatch('情境二', 1, 5);
    console.log('\n全部測試通過 ✔');
  } finally {
    child.kill();
  }
}
main().catch(e => { console.error('測試失敗:', e); process.exit(1); });
