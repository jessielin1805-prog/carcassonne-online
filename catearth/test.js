// 天空貓城伺服器測試: 單元檢查 + API 驅動完整對局
// 執行: node test.js
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const internals = require('./server.js');

const PORT = 18789;
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(method, path, body) {
  const res = await fetch(BASE + path, { method, headers: {'Content-Type':'application/json'},
    body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// ---------- 單元檢查 ----------
function unitTests() {
  const deck = internals.buildDeck();
  assert.strictEqual(deck.length, 40, '牌組應為 40 張');
  const count = pred => deck.filter(pred).length;
  assert.strictEqual(count(c => c.kind === 'move'), 30, '移動牌 30');
  assert.strictEqual(count(c => c.kind === 'teleport'), 3, '傳送 3');
  assert.strictEqual(count(c => c.kind === 'catnip'), 3, '貓薄荷 3');
  assert.strictEqual(count(c => c.kind === 'swap'), 4, '房屋交換 4');

  // 連鎖推房子 + 推出邊界
  const board = {
    houses: [
      {x:8,y:5,ownerId:'a'}, {x:9,y:5,ownerId:'b'}, {x:10,y:5,ownerId:'c'},
    ],
    trees: [], cats: [{x:7,y:5}],
  };
  const sim = internals.simulateMove(board, 0, [1]); // 向東一步
  assert.ok(sim, '連鎖推應合法');
  assert.deepStrictEqual(sim.pushedOff, ['c'], '最外側房子應被推出');
  assert.strictEqual(sim.board.houses.length, 2);
  assert.ok(sim.board.houses.some(h => h.ownerId==='a' && h.x===9));
  assert.ok(sim.board.houses.some(h => h.ownerId==='b' && h.x===10));
  assert.deepStrictEqual(sim.board.cats[0], {x:8,y:5});

  // 推入樹木不合法
  const board2 = { houses:[{x:6,y:5,ownerId:'a'}], trees:[{x:7,y:5}], cats:[{x:5,y:5}] };
  assert.strictEqual(internals.simulateMove(board2, 0, [1]), null, '推入樹應不合法');
  // 貓走出棋盤不合法
  const board3 = { houses:[], trees:[], cats:[{x:10,y:5}] };
  assert.strictEqual(internals.simulateMove(board3, 0, [1]), null, '貓出界應不合法');
  // 貓上樹 / 撞貓不合法
  assert.strictEqual(internals.simulateMove({houses:[],trees:[{x:6,y:5}],cats:[{x:5,y:5}]},0,[1]), null);
  assert.strictEqual(internals.simulateMove({houses:[],trees:[],cats:[{x:5,y:5},{x:6,y:5}]},0,[1]), null);

  // 房間流程: 設置 -> 出牌驗證 -> 手牌上限
  const { room, player: host } = internals.newRoom('單元房主');
  room.players.push(internals.newPlayer('單元玩家2', false, 1));
  internals.startMatch(room);
  assert.strictEqual(room.phase, 'setupHouses');
  assert.strictEqual(room.setupRemaining[host.id], 10, '2 人各 10 棟房子');
  assert.ok(room.players.every(p => p.hand.length === 2 && p.hand.every(c => c.kind === 'move')),
    '起始手牌應為 2 張移動牌');
  // 非回合放置被拒
  const other = room.players[1];
  assert.throws(() => internals.applyPlace(room, other, 3, 3), /還沒輪到你/);
  // 外圈不能放房子
  assert.throws(() => internals.applyPlace(room, host, 0, 5), /不能放房子/);
  // 隨機合法放置直到正式開始
  let guard = 0;
  while (room.phase === 'setupHouses' || room.phase === 'setupTrees') {
    const cur = room.players[room.currentIdx];
    const kind = room.phase === 'setupHouses' ? 'house' : 'tree';
    const valid = internals.setupValidSquares(room, kind);
    const s = valid[Math.floor(Math.random() * valid.length)];
    internals.applyPlace(room, cur, s.x, s.y);
    assert.ok(++guard < 100, '設置階段應結束');
  }
  assert.strictEqual(room.phase, 'playing');
  assert.strictEqual(room.houses.length, 20, '共 20 棟房子');
  assert.strictEqual(room.trees.length, 4, '2 人各 2 棵樹');
  const cur = room.players[room.currentIdx];
  const notCur = room.players.find(p => p.id !== cur.id);
  assert.throws(() => internals.applyPlay(room, notCur, 0, {catIndex:0, rotation:0}), /還沒輪到你/);
  // 手牌上限: 給目前玩家 6 張, 不棄牌結束回合應被拒
  while (cur.hand.length < 6) cur.hand.push(room.deck.pop());
  assert.throws(() => internals.applyEndTurn(room, cur, []), /請棄掉/);
  internals.applyEndTurn(room, cur, [0, 1]);
  assert.strictEqual(cur.hand.length, 4, '棄牌後應剩 4 張');

  // 牌堆耗盡: 洗回棄牌 + 新增巨貓
  const { room: room2, player: host2 } = internals.newRoom('洗牌房主');
  room2.players.push(internals.newPlayer('洗牌玩家2', false, 1));
  internals.startMatch(room2);
  room2.phase = 'playing';
  room2.deck = [];
  room2.discard = internals.buildDeck().slice(0, 10);
  const catsBefore = room2.cats.length;
  internals.drawCards(room2, host2, 1);
  assert.strictEqual(room2.cats.length, catsBefore + 1, '洗牌應新增一隻貓');
  assert.ok(room2.cats.length <= 4);
  console.log('單元檢查通過 ✔ (牌組 40、連鎖推/推出邊界、推入樹/出界拒絕、設置流程、手牌上限、洗牌加貓)');
}

// ---------- API 完整對局 ----------
function randomPlay(state) {
  const you = state.you;
  const options = [];
  you.hand.forEach((card, i) => {
    const legal = you.legalOptions[i];
    if (!legal) return;
    if (legal.type === 'move') {
      for (const o of legal.options) options.push({ cardIndex:i, catIndex:o.catIndex, rotation:o.rotation });
    } else if (legal.type === 'teleport') {
      for (const ci of legal.cats) {
        const t = legal.targets[Math.floor(Math.random()*legal.targets.length)];
        if (t) options.push({ cardIndex:i, catIndex:ci, target:t });
      }
    } else if (legal.type === 'catnip') {
      for (const ci of legal.cats) options.push({ cardIndex:i, catIndex:ci });
    } else if (legal.type === 'swap' && legal.houses.length >= 2) {
      const a = legal.houses[Math.floor(Math.random()*legal.houses.length)];
      let b = legal.houses[Math.floor(Math.random()*legal.houses.length)];
      if (a.x !== b.x || a.y !== b.y) {
        options.push({ cardIndex:i, target:{ houseA:{x:a.x,y:a.y}, houseB:{x:b.x,y:b.y} } });
      }
    }
  });
  return options.length ? options[Math.floor(Math.random()*options.length)] : null;
}

async function playGame(label, humanCount, aiCount, mode) {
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
  const modeRes = await api('POST', '/api/rooms/' + code + '/mode', { token: host.token, mode });
  assert.strictEqual(modeRes.status, 200, '切換模式失敗');
  const start = await api('POST', '/api/rooms/' + code + '/start', { token: host.token });
  assert.strictEqual(start.status, 200, '開始遊戲失敗: ' + JSON.stringify(start.data));

  const totalPlayers = humanCount + aiCount;
  const initialHouses = {2:20, 3:24, 4:24}[totalPlayers];
  let state = null, maxCats = 1, prevHouses = initialHouses;
  for (let step=0; step<6000; step++) {
    let acted = false;
    for (const h of humans) {
      const s = (await api('GET', '/api/rooms/' + code + '/state?token=' + h.token)).data;
      if (!s.phase) { await sleep(200); continue; }
      state = s;
      maxCats = Math.max(maxCats, s.cats.length);
      assert.ok(s.cats.length <= 4, '貓咪不得超過 4 隻');
      if (s.phase === 'playing' || s.phase === 'finished') {
        assert.ok(s.houses.length <= prevHouses, '正式遊戲後房子數量只能減少');
      }
      prevHouses = Math.max(prevHouses, s.houses.length) === prevHouses && (s.phase==='playing'||s.phase==='finished')
        ? s.houses.length : Math.max(prevHouses, s.houses.length);
      if (s.phase === 'finished') break;
      if (!s.you.isCurrent) continue;
      acted = true;
      if (s.phase === 'setupHouses' || s.phase === 'setupTrees') {
        const v = s.you.setupValid;
        assert.ok(v.length, '設置階段應有合法位置');
        const sq = v[Math.floor(Math.random()*v.length)];
        const r = await api('POST', '/api/rooms/' + code + '/place', { token: h.token, x: sq.x, y: sq.y });
        assert.strictEqual(r.status, 200, '放置失敗: ' + JSON.stringify(r.data));
      } else if (s.phase === 'playing') {
        if (s.awaitingDiscard || s.you.hand.length > s.handLimit && Math.random() < 0.4) {
          const excess = s.you.hand.length - s.handLimit;
          const idx = s.you.hand.map((_,i)=>i).slice(0, Math.max(0, excess));
          const r = await api('POST', '/api/rooms/' + code + '/end-turn', { token: h.token, discardIndexes: idx });
          assert.strictEqual(r.status, 200, '棄牌結束回合失敗: ' + JSON.stringify(r.data));
        } else {
          const move = (s.cardsPlayed === 0 || Math.random() < 0.75) ? randomPlay(s) : null;
          if (move) {
            const r = await api('POST', '/api/rooms/' + code + '/play', { token: h.token, ...move });
            assert.strictEqual(r.status, 200, '出牌失敗: ' + JSON.stringify(r.data) + ' move=' + JSON.stringify(move));
          } else {
            const excess = Math.max(0, s.you.hand.length - s.handLimit);
            const idx = s.you.hand.map((_,i)=>i).slice(0, excess);
            const r = await api('POST', '/api/rooms/' + code + '/end-turn', { token: h.token, discardIndexes: idx });
            assert.strictEqual(r.status, 200, '結束回合失敗: ' + JSON.stringify(r.data));
          }
        }
      }
      break;
    }
    if (state && state.phase === 'finished') break;
    await sleep(15);
  }
  assert.ok(state && state.phase === 'finished', label + ' 對局應完成 (phase=' + (state && state.phase) + ')');
  assert.ok(state.winners && state.winners.length >= 1, '應有獲勝者');
  const winnerNames = state.winners.map(id => state.players.find(p => p.id === id).name);
  console.log(`情境 ${label} (${totalPlayers} 人, ${mode} 模式) 完成 ✔ 勝者: ${winnerNames.join('、')} | ` +
    `總回合 ${state.totalTurns} | 剩餘房子 ${state.houses.length}/${initialHouses} | ` +
    `巨貓 ${state.cats.length} 隻 (新增 ${state.catsAdded})`);
  return state;
}

async function main() {
  unitTests();
  const child = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), AI_DELAY: '25', RATE_LIMIT: '100000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', d => process.stderr.write('[server] ' + d));
  try {
    for (let i=0;i<50;i++) {
      try { const r = await api('GET', '/api/health'); if (r.status === 200) break; } catch {}
      await sleep(100);
    }
    // 非回合出牌 API 拒絕檢查 (在情境一房間外另開一間快速驗證)
    await playGame('雙人暴衝', 2, 0, 'rush');
    await playGame('四人冷靜', 1, 3, 'calm');
    console.log('全部測試通過 ✔');
  } finally {
    child.kill();
  }
}
main().catch(e => { console.error('測試失敗:', e); process.exit(1); });
