// 地產大亨測試 — node test.js (無外部相依)
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const srv = require('./server.js');

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; }
  else { failed++; console.error('  ✗ FAIL:', msg); }
}
function eq(actual, expected, msg) {
  assert(actual === expected, msg + ' (expected ' + expected + ', got ' + actual + ')');
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

let base = '';
async function req(method, p, body) {
  const res = await fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text };
}
async function makeGame(humans, ais) {
  const created = await req('POST', '/api/rooms', { nickname: '玩家1' });
  const code = created.data.roomCode;
  const tokens = [created.data.token];
  for (let i = 1; i < humans; i++) {
    const j = await req('POST', `/api/rooms/${code}/join`, { nickname: '玩家' + (i + 1) });
    tokens.push(j.data.token);
  }
  for (let i = 0; i < (ais || 0); i++) {
    await req('POST', `/api/rooms/${code}/ai`, { token: tokens[0] });
  }
  const started = await req('POST', `/api/rooms/${code}/start`, { token: tokens[0] });
  if (started.status !== 200) throw new Error('start failed: ' + JSON.stringify(started.data));
  return { code, tokens, room: srv.rooms.get(code) };
}
const act = (g, who, action, body) =>
  req('POST', `/api/rooms/${g.code}/${action}`, { token: g.tokens[who], ...(body || {}) });
async function state(g, who) {
  const r = await req('GET', `/api/rooms/${g.code}/state?token=${g.tokens[who || 0]}`);
  return r.data;
}
function resetGame(room, cash) {
  room.phase = 'playing';
  room.winnerIdx = -1; room.winnerCounted = false;
  room.boardState = srv.BOARD.map(() => ({ owner: -1, houses: 0, mortgaged: false }));
  room.pending = null; room.pendingTrade = null; room.payQueue = [];
  room.currentIdx = 0; room.turnPhase = 'preRoll'; room.round = 1;
  room.doublesCount = 0; room.currentDoubles = false; room.dice = null;
  room.forcedDice = [];
  room.players.forEach(p => {
    p.cash = cash == null ? 1000 : cash; p.position = 0; p.inJail = false;
    p.jailTurns = 0; p.jailCardDecks = []; p.bankrupt = false;
  });
}
function setTurn(room, idx, phase) {
  room.currentIdx = idx;
  room.turnPhase = phase || 'preRoll';
  room.pending = null; room.pendingTrade = null; room.payQueue = [];
  room.doublesCount = 0; room.currentDoubles = false;
}
const give = (room, owner, idx, houses, mortgaged) => {
  room.boardState[idx] = { owner, houses: houses || 0, mortgaged: !!mortgaged };
};

async function main() {
  const server = http.createServer(srv.createHandler());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;

  console.log('== smoke / lobby ==');
  {
    const home = await req('GET', '/');
    eq(home.status, 200, 'GET / 200');
    assert(home.text.includes('地產大亨'), '首頁標題含地產大亨');
    const health = await req('GET', '/api/health');
    eq(health.data.ok, true, 'health ok');
    const created = await req('POST', '/api/rooms', { nickname: '測試員' });
    eq(created.status, 200, '建立房間 200');
    assert(/^[A-Z0-9]{5}$/.test(created.data.roomCode), '房間代碼 5 碼');
    assert(!!created.data.token, '回傳 token');
    const code = created.data.roomCode, token = created.data.token;
    const early = await req('POST', `/api/rooms/${code}/start`, { token });
    eq(early.status, 400, '1 人不能開始');
    for (let i = 0; i < 3; i++) await req('POST', `/api/rooms/${code}/ai`, { token });
    const full = await req('POST', `/api/rooms/${code}/ai`, { token });
    eq(full.status, 400, '最多 4 人，AI 不能再加');
    const joinFull = await req('POST', `/api/rooms/${code}/join`, { nickname: '路人' });
    eq(joinFull.status, 400, '滿房不能加入');
    const badState = await req('GET', `/api/rooms/${code}/state?token=wrong`);
    eq(badState.status, 401, '錯誤 token 401');
  }

  console.log('== 棋盤組成 ==');
  {
    const B = srv.BOARD;
    eq(B.length, 40, '40 格');
    const streets = B.filter(s => s.type === 'street');
    eq(streets.length, 22, '22 條街道');
    const sizes = srv.GROUP_SPACES.map(g => g.length);
    eq(sizes.join(','), '2,3,3,3,3,3,3,2', '顏色組大小 2/3/3/3/3/3/3/2');
    eq(B.filter(s => s.type === 'station').length, 4, '4 車站');
    eq(B.filter(s => s.type === 'utility').length, 2, '2 公共事業');
    eq(B.filter(s => s.type === 'chance').length, 3, '機會 x3');
    eq(B.filter(s => s.type === 'community').length, 3, '命運 x3');
    eq(B[0].type, 'go', '0 起點');
    eq(B[10].type, 'jail', '10 監獄');
    eq(B[20].type, 'parking', '20 免費停車');
    eq(B[30].type, 'goToJail', '30 入獄');
    eq(B[4].amount, 200, '所得稅 200');
    eq(B[38].amount, 100, '奢侈稅 100');
    eq([5, 15, 25, 35].every(i => B[i].type === 'station' && B[i].price === 200), true, '車站位置/價格');
    eq([12, 28].every(i => B[i].type === 'utility' && B[i].price === 150), true, '公共事業位置/價格');
    eq(Math.min(...streets.map(s => s.price)), 60, '最低街價 60');
    eq(Math.max(...streets.map(s => s.price)), 400, '最高街價 400');
    assert(streets.every(s => s.mortgage === s.price / 2), '抵押 = 半價');
    assert(streets.every(s => s.rents.length === 6), '每街 6 段租金');
    eq(srv.CHANCE_CARDS.length, 16, '機會牌 16 張');
    eq(srv.COMMUNITY_CARDS.length, 16, '命運牌 16 張');
  }

  console.log('== 租金計算 ==');
  {
    const bs = () => srv.BOARD.map(() => ({ owner: -1, houses: 0, mortgaged: false }));
    let b = bs(); b[39].owner = 1;
    eq(srv.calcRent(b, 39, 7), 50, '空地基本租金');
    b[37].owner = 1;
    eq(srv.calcRent(b, 39, 7), 100, '集滿同色空地租金加倍');
    b[37].mortgaged = true;
    eq(srv.calcRent(b, 39, 7), 50, '同色有抵押不加倍');
    b = bs(); b[39] = { owner: 1, houses: 3, mortgaged: false };
    eq(srv.calcRent(b, 39, 7), 1400, '3 棟房租金');
    b[39].houses = 5;
    eq(srv.calcRent(b, 39, 7), 2000, '旅館租金');
    b[39].mortgaged = true;
    eq(srv.calcRent(b, 39, 7), 0, '抵押中不收租');
    b = bs();
    [5, 15, 25, 35].forEach((idx, i) => {
      b[idx].owner = 1;
      eq(srv.calcRent(b, idx, 7), [25, 50, 100, 200][i], '車站 ' + (i + 1) + ' 座租金');
    });
    b = bs(); b[12].owner = 1;
    eq(srv.calcRent(b, 12, 8), 32, '公共事業一間 x4');
    b[28].owner = 1;
    eq(srv.calcRent(b, 12, 8), 80, '公共事業兩間 x10');
    eq(srv.calcRent(bs(), 6, 8), 0, '無主不收租');
  }

  console.log('== 移動 / 經過起點 / 買地 / 租金 ==');
  {
    const g = await makeGame(2, 0);
    const room = g.room;
    resetGame(room, 1500);
    room.players[0].position = 36;
    srv.setNextDice(room, [2, 3]);
    await act(g, 0, 'roll');
    eq(room.players[0].position, 1, '移動到 1 號格');
    eq(room.players[0].cash, 1700, '經過起點 +200');
    eq(room.pending && room.pending.type, 'buy', '無主地產進入買地抉擇');
    await act(g, 0, 'decline');
    eq(room.boardState[1].owner, -1, '不買則仍無主');
    eq(room.turnPhase, 'postRoll', '不買後等待結束回合');
    // 停在起點
    setTurn(room, 0); room.players[0].position = 35; room.players[0].cash = 1000;
    srv.setNextDice(room, [2, 3]);
    await act(g, 0, 'roll');
    eq(room.players[0].position, 0, '停在起點');
    eq(room.players[0].cash, 1200, '停在起點 +200');
    // 買地
    setTurn(room, 0); room.players[0].position = 2; room.players[0].cash = 1000;
    srv.setNextDice(room, [1, 3]);
    await act(g, 0, 'roll');
    eq(room.players[0].position, 6, '移動到九份山城');
    await act(g, 0, 'buy');
    eq(room.boardState[6].owner, 0, '買下地產');
    eq(room.players[0].cash, 900, '扣買價 100');
    // 別人停上來付租金
    setTurn(room, 1); room.players[1].position = 3; room.players[1].cash = 1000;
    srv.setNextDice(room, [1, 2]);
    await act(g, 1, 'roll');
    eq(room.players[1].cash, 994, '付基本租金 6');
    eq(room.players[0].cash, 906, '地主收租金');
    // 現金不足不能買
    setTurn(room, 1); room.players[1].position = 36; room.players[1].cash = 100;
    srv.setNextDice(room, [1, 2]); // -> 39 信義商圈 400, 經過起點 +200 = 300 仍不足
    await act(g, 1, 'roll');
    const buyFail = await act(g, 1, 'buy');
    eq(buyFail.status, 400, '現金不足買地被拒');
    await act(g, 1, 'decline');
    // 非自己回合不能擲骰
    setTurn(room, 0);
    const wrongTurn = await act(g, 1, 'roll');
    eq(wrongTurn.status, 403, '非自己回合擲骰 403');
  }

  console.log('== 雙骰 / 三次雙骰入獄 ==');
  {
    const g = await makeGame(2, 0);
    const room = g.room;
    resetGame(room, 1000);
    srv.setNextDice(room, [2, 2]); // -> 4 所得稅 200
    await act(g, 0, 'roll');
    eq(room.players[0].cash, 800, '所得稅扣 200');
    eq(room.turnPhase, 'preRoll', '雙骰後可再擲');
    srv.setNextCard(room, 'chance', 'c8'); // +50
    srv.setNextDice(room, [1, 2]); // -> 7 機會
    await act(g, 0, 'roll');
    eq(room.players[0].cash, 850, '機會卡 +50');
    eq(room.turnPhase, 'postRoll', '非雙骰結算後等待結束');
    // 三次雙骰
    resetGame(room, 1000);
    srv.setNextCard(room, 'community', 'm12'); // +25
    srv.setNextDice(room, [1, 1]); // -> 2 命運
    await act(g, 0, 'roll');
    eq(room.turnPhase, 'preRoll', '第一次雙骰再擲');
    srv.setNextDice(room, [2, 2]); // -> 6 買地抉擇
    await act(g, 0, 'roll');
    await act(g, 0, 'decline');
    eq(room.turnPhase, 'preRoll', '第二次雙骰再擲');
    srv.setNextDice(room, [3, 3]); // 第三次雙骰 -> 入獄不移動
    await act(g, 0, 'roll');
    eq(room.players[0].inJail, true, '三次雙骰入獄');
    eq(room.players[0].position, 10, '入獄位置 10');
    eq(room.currentIdx, 1, '入獄後換下一位');
  }

  console.log('== 監獄 ==');
  {
    const g = await makeGame(2, 0);
    const room = g.room;
    // 繳保釋金
    resetGame(room, 1000);
    room.players[0].inJail = true; room.players[0].position = 10;
    setTurn(room, 0, 'jailChoice');
    await act(g, 0, 'pay-jail');
    eq(room.players[0].cash, 950, '保釋金 50');
    eq(room.players[0].inJail, false, '繳錢出獄');
    eq(room.turnPhase, 'preRoll', '出獄後擲骰');
    // 免獄卡
    resetGame(room, 1000);
    room.players[0].inJail = true; room.players[0].position = 10;
    room.players[0].jailCardDecks = ['chance'];
    setTurn(room, 0, 'jailChoice');
    await act(g, 0, 'use-jail-card');
    eq(room.players[0].inJail, false, '免獄卡出獄');
    eq(room.players[0].jailCardDecks.length, 0, '免獄卡消耗');
    assert(room.discards.chance.includes('c9'), '免獄卡回棄牌堆');
    eq(room.players[0].cash, 1000, '免獄卡不扣錢');
    // 試擲雙骰成功 (不額外再擲)
    resetGame(room, 1000);
    room.players[0].inJail = true; room.players[0].position = 10;
    setTurn(room, 0, 'jailChoice');
    srv.setNextDice(room, [3, 3]);
    await act(g, 0, 'roll-jail');
    eq(room.players[0].inJail, false, '雙骰出獄');
    eq(room.players[0].position, 16, '出獄前進 6 格');
    await act(g, 0, 'decline');
    eq(room.turnPhase, 'postRoll', '監獄雙骰不額外再擲');
    // 試擲失敗一次
    resetGame(room, 1000);
    room.players[0].inJail = true; room.players[0].position = 10;
    setTurn(room, 0, 'jailChoice');
    srv.setNextDice(room, [1, 2]);
    await act(g, 0, 'roll-jail');
    eq(room.players[0].inJail, true, '試擲失敗留在監獄');
    eq(room.players[0].jailTurns, 1, '失敗次數 1');
    eq(room.turnPhase, 'postRoll', '失敗後等待結束回合');
    // 第三次失敗強制繳錢前進
    resetGame(room, 1000);
    room.players[0].inJail = true; room.players[0].position = 10; room.players[0].jailTurns = 2;
    setTurn(room, 0, 'jailChoice');
    srv.setNextDice(room, [1, 2]);
    await act(g, 0, 'roll-jail');
    eq(room.players[0].inJail, false, '三次失敗繳錢出獄');
    eq(room.players[0].cash, 950, '強制保釋金 50');
    eq(room.players[0].position, 13, '依最後點數前進 3 格');
    await act(g, 0, 'decline');
    // 入獄格
    resetGame(room, 1000);
    room.players[0].position = 27;
    srv.setNextDice(room, [1, 2]); // -> 30 入獄
    await act(g, 0, 'roll');
    eq(room.players[0].inJail, true, '停入獄格入獄');
    eq(room.players[0].position, 10, '移到監獄');
  }

  console.log('== 機會 / 命運牌 ==');
  {
    const g = await makeGame(3, 0);
    const room = g.room;
    async function landChance(cardId, setup) {
      resetGame(room, 1000);
      if (setup) setup();
      srv.setNextCard(room, 'chance', cardId);
      room.players[0].position = 4;
      srv.setNextDice(room, [1, 2]); // -> 7 機會
      await act(g, 0, 'roll');
    }
    await landChance('c8');
    eq(room.players[0].cash, 1050, '機會: 銀行付 50');
    await landChance('c13');
    eq(room.players[0].cash, 985, '機會: 罰款 15');
    await landChance('c9');
    eq(room.players[0].jailCardDecks.length, 1, '機會: 取得免獄卡');
    await landChance('c2');
    eq(room.players[0].position, 39, '機會: 前進信義商圈');
    eq(room.pending && room.pending.type, 'buy', '牌面移動後可買地');
    await act(g, 0, 'decline');
    await landChance('c1');
    eq(room.players[0].position, 0, '機會: 回到起點');
    eq(room.players[0].cash, 1200, '機會: 回起點領 200');
    await landChance('c10');
    eq(room.players[0].position, 4, '機會: 後退 3 格到所得稅');
    eq(room.players[0].cash, 800, '後退後結算所得稅');
    await landChance('c11');
    eq(room.players[0].inJail, true, '機會: 直接入獄');
    eq(room.players[0].cash, 1000, '入獄不領錢');
    await landChance('c12', () => { give(room, 0, 1, 2); give(room, 0, 3, 2); give(room, 0, 6, 5); });
    eq(room.players[0].cash, 1000 - 4 * 25 - 100, '機會: 維修費 4 房 + 1 旅館');
    await landChance('c15');
    eq(room.players[0].cash, 900, '機會: 付每位玩家 50');
    eq(room.players[1].cash, 1050, '其他玩家收到 50');
    await landChance('c5', () => { give(room, 1, 15); give(room, 1, 25); });
    eq(room.players[0].position, 15, '機會: 最近車站');
    eq(room.players[0].cash, 900, '車站雙倍租金 (2 座 50x2)');
    eq(room.players[1].cash, 1100, '車站地主收雙倍租金');
    // 最近公共事業: 擲骰 x10
    resetGame(room, 1000);
    give(room, 1, 12);
    srv.setNextCard(room, 'chance', 'c7');
    room.players[0].position = 4;
    srv.setNextDice(room, [1, 2]); // -> 7 機會
    srv.setNextDice(room, [3, 4]); // 租金骰 7 x10 = 70
    await act(g, 0, 'roll');
    eq(room.players[0].position, 12, '機會: 最近公共事業');
    eq(room.players[0].cash, 930, '公共事業租金骰點 x10');
    // 命運: 生日收錢
    resetGame(room, 1000);
    srv.setNextCard(room, 'community', 'm7');
    room.players[0].position = 39;
    srv.setNextDice(room, [1, 2]); // 經過起點 -> 2 命運
    await act(g, 0, 'roll');
    eq(room.players[0].cash, 1000 + 200 + 20, '命運: 每位玩家付 10 + 經過起點');
    eq(room.players[1].cash, 990, '命運: 付款者扣 10');
    // 命運: 維修費
    resetGame(room, 1000);
    give(room, 0, 1, 1); give(room, 0, 3, 5);
    srv.setNextCard(room, 'community', 'm13');
    room.players[0].position = 14;
    srv.setNextDice(room, [1, 2]); // -> 17 命運
    await act(g, 0, 'roll');
    eq(room.players[0].cash, 1000 - 40 - 115, '命運: 維修費 1 房 + 1 旅館');
    // 牌堆抽完洗牌
    resetGame(room, 1000);
    room.decks.chance = [];
    room.discards.chance = ['c8'];
    room.players[0].position = 4;
    srv.setNextDice(room, [1, 2]);
    await act(g, 0, 'roll');
    eq(room.players[0].cash, 1050, '牌堆空時洗棄牌重抽');
  }

  console.log('== 蓋房 / 賣房 ==');
  {
    const g = await makeGame(2, 0);
    const room = g.room;
    resetGame(room, 2000);
    give(room, 0, 6); give(room, 0, 8); give(room, 0, 9);
    let r = await act(g, 0, 'build', { spaceIdx: 6 });
    eq(r.status, 200, '集滿同色可蓋房');
    eq(room.boardState[6].houses, 1, '蓋了 1 棟');
    eq(room.players[0].cash, 1950, '蓋房扣 50');
    r = await act(g, 0, 'build', { spaceIdx: 6 });
    eq(r.status, 400, '不平均蓋房被拒');
    // 平均蓋到旅館
    for (let level = 0; level < 4; level++) {
      for (const idx of [6, 8, 9]) {
        if (room.boardState[idx].houses <= level) await act(g, 0, 'build', { spaceIdx: idx });
      }
    }
    eq(room.boardState[6].houses, 4, '蓋滿 4 棟');
    r = await act(g, 0, 'build', { spaceIdx: 6 });
    eq(r.status, 200, '4 棟升級旅館');
    eq(room.boardState[6].houses, 5, '旅館建成');
    const cashBefore = room.players[0].cash;
    r = await act(g, 0, 'sell-building', { spaceIdx: 8 });
    eq(r.status, 400, '不平均賣房被拒 (先賣旅館)');
    r = await act(g, 0, 'sell-building', { spaceIdx: 6 });
    eq(r.status, 200, '賣旅館');
    eq(room.boardState[6].houses, 4, '旅館賣掉回到 4 棟');
    eq(room.players[0].cash, cashBefore + 25, '賣建築回收半價');
    // 未集滿不能蓋
    resetGame(room, 1000);
    give(room, 0, 6); give(room, 0, 8);
    r = await act(g, 0, 'build', { spaceIdx: 6 });
    eq(r.status, 400, '未集滿同色不能蓋房');
    // 同色抵押擋蓋房
    give(room, 0, 9, 0, true);
    r = await act(g, 0, 'build', { spaceIdx: 6 });
    eq(r.status, 400, '同色有抵押不能蓋房');
    // 別人的地不能蓋
    give(room, 1, 11); give(room, 1, 13); give(room, 1, 14);
    r = await act(g, 0, 'build', { spaceIdx: 11 });
    eq(r.status, 403, '不能在別人的地蓋房');
  }

  console.log('== 抵押 / 贖回 ==');
  {
    const g = await makeGame(2, 0);
    const room = g.room;
    resetGame(room, 1000);
    give(room, 0, 39);
    let r = await act(g, 0, 'mortgage', { spaceIdx: 39 });
    eq(r.status, 200, '抵押成功');
    eq(room.players[0].cash, 1200, '抵押取得半價 200');
    eq(room.boardState[39].mortgaged, true, '抵押狀態');
    r = await act(g, 0, 'unmortgage', { spaceIdx: 39 });
    eq(r.status, 200, '贖回成功');
    eq(room.players[0].cash, 1200 - 220, '贖回付抵押值 +10%');
    eq(room.boardState[39].mortgaged, false, '贖回後解除抵押');
    // 有建築的同色不能抵押
    give(room, 0, 1, 1); give(room, 0, 3);
    r = await act(g, 0, 'mortgage', { spaceIdx: 3 });
    eq(r.status, 400, '同色有建築不能抵押');
    // 抵押中停上去不付租
    resetGame(room, 1000);
    give(room, 1, 39, 0, true);
    room.players[0].position = 36;
    srv.setNextDice(room, [1, 2]);
    await act(g, 0, 'roll');
    eq(room.players[0].cash, 1000, '抵押地產不收租');
  }

  console.log('== 交易 ==');
  {
    const g = await makeGame(3, 0);
    const room = g.room;
    resetGame(room, 1000);
    give(room, 0, 6); give(room, 1, 8);
    let r = await act(g, 0, 'trade', { targetIdx: 1, offerCash: 100, requestProps: [8] });
    eq(r.status, 200, '提出交易');
    eq(room.turnPhase, 'trade', '交易等待回覆');
    r = await act(g, 0, 'roll');
    eq(r.status, 400, '交易未決不能擲骰');
    r = await act(g, 2, 'trade-respond', { accept: true });
    eq(r.status, 403, '非交易對象不能回覆');
    r = await act(g, 1, 'trade-respond', { accept: true });
    eq(r.status, 200, '接受交易');
    eq(room.boardState[8].owner, 0, '地產轉移');
    eq(room.players[0].cash, 900, '提案者付現金');
    eq(room.players[1].cash, 1100, '對方收現金');
    eq(room.turnPhase, 'preRoll', '交易後回到原階段');
    // 拒絕
    r = await act(g, 0, 'trade', { targetIdx: 1, offerProps: [6], requestCash: 50 });
    eq(r.status, 200, '再次提出交易');
    await act(g, 1, 'trade-respond', { accept: false });
    eq(room.boardState[6].owner, 0, '拒絕後地產不變');
    eq(room.players[1].cash, 1100, '拒絕後現金不變');
    // 取消
    await act(g, 0, 'trade', { targetIdx: 1, offerCash: 10, requestCash: 10 });
    await act(g, 0, 'trade-cancel');
    eq(room.pendingTrade, null, '提案者可取消');
    // 驗證: 不是自己的地
    r = await act(g, 0, 'trade', { targetIdx: 1, offerProps: [39], requestCash: 10 });
    eq(r.status, 400, '交易非自己地產被拒');
    // 驗證: 現金不足
    r = await act(g, 0, 'trade', { targetIdx: 1, offerCash: 99999, requestCash: 10 });
    eq(r.status, 400, '交易現金不足被拒');
    // 驗證: 有建築的街道
    give(room, 0, 1, 1); give(room, 0, 3);
    r = await act(g, 0, 'trade', { targetIdx: 1, offerProps: [3], requestCash: 10 });
    eq(r.status, 400, '有建築的同色街道不可交易');
    // 抵押地產可交易, 抵押保留
    resetGame(room, 1000);
    give(room, 0, 39, 0, true);
    await act(g, 0, 'trade', { targetIdx: 1, offerProps: [39], requestCash: 100 });
    await act(g, 1, 'trade-respond', { accept: true });
    eq(room.boardState[39].owner, 1, '抵押地產交易轉移');
    eq(room.boardState[39].mortgaged, true, '抵押狀態保留');
  }

  console.log('== AI 交易評估 ==');
  {
    const g = await makeGame(1, 1);
    const room = g.room;
    srv.setAIDelay(room, 1);
    resetGame(room, 1000);
    give(room, 0, 6); give(room, 1, 8); give(room, 1, 9);
    // AI 收到 6 可集滿淺藍組, 付 100 划算 -> 接受
    await act(g, 0, 'trade', { targetIdx: 1, offerProps: [6], requestCash: 100 });
    for (let i = 0; i < 50 && room.pendingTrade; i++) await sleep(20);
    eq(room.pendingTrade, null, 'AI 已回覆交易');
    eq(room.boardState[6].owner, 1, 'AI 接受集滿成套的交易');
    // 明顯虧本 -> 拒絕
    resetGame(room, 1000);
    give(room, 1, 39);
    await act(g, 0, 'trade', { targetIdx: 1, offerCash: 10, requestProps: [39] });
    for (let i = 0; i < 50 && room.pendingTrade; i++) await sleep(20);
    eq(room.boardState[39].owner, 1, 'AI 拒絕虧本交易');
  }

  console.log('== 債務籌錢 ==');
  {
    const g = await makeGame(2, 0);
    const room = g.room;
    resetGame(room, 1000);
    room.players[0].cash = 100;
    give(room, 0, 1, 2); give(room, 0, 3, 2); // 可賣建築
    give(room, 0, 31); give(room, 0, 32); // 可抵押 150+150
    give(room, 1, 24, 2); // 租金 300
    room.players[0].position = 21;
    srv.setNextDice(room, [1, 2]); // -> 24
    await act(g, 0, 'roll');
    eq(room.pending && room.pending.type, 'debt', '現金不足進入債務階段');
    eq(room.pending.amount, 300, '債務金額 = 租金 300');
    let r = await act(g, 0, 'pay-debt');
    eq(r.status, 400, '現金不足不能繳清');
    r = await act(g, 0, 'end-turn');
    eq(r.status, 400, '債務中不能結束回合');
    await act(g, 0, 'sell-building', { spaceIdx: 1 }); // +25
    eq(room.players[0].cash, 125, '賣建築籌錢');
    await act(g, 0, 'mortgage', { spaceIdx: 31 }); // +150
    await act(g, 0, 'mortgage', { spaceIdx: 32 }); // +150
    eq(room.players[0].cash, 425, '抵押籌錢');
    r = await act(g, 0, 'pay-debt');
    eq(r.status, 200, '籌夠後繳清');
    eq(room.players[0].cash, 125, '繳清後現金');
    eq(room.players[1].cash, 1300, '債權人收到租金');
    eq(room.turnPhase, 'postRoll', '繳清後回到結算後階段');
  }

  console.log('== 破產 ==');
  {
    // 破產給玩家 + 最後存活者獲勝
    const g = await makeGame(2, 0);
    const room = g.room;
    resetGame(room, 1000);
    room.players[0].cash = 10;
    room.players[0].jailCardDecks = ['chance'];
    give(room, 0, 6, 0, true);
    give(room, 1, 39, 5); // 旅館租金 2000
    room.players[0].position = 36;
    srv.setNextDice(room, [1, 2]); // 經過起點 +200 -> 39
    await act(g, 0, 'roll');
    eq(room.pending && room.pending.type, 'debt', '付不起旅館租金進入債務');
    await act(g, 0, 'bankrupt');
    eq(room.players[0].bankrupt, true, '宣告破產');
    eq(room.players[0].cash, 0, '破產現金歸零');
    eq(room.boardState[6].owner, 1, '地產轉給債權人');
    eq(room.boardState[6].mortgaged, true, '抵押保留轉移');
    eq(room.players[1].jailCardDecks.length, 1, '免獄卡轉給債權人');
    eq(room.phase, 'finished', '只剩一位存活遊戲結束');
    eq(room.winnerIdx, 1, '最後存活者獲勝');
    eq(room.wins[room.players[1].id], 1, '累計勝場 +1');
    // rematch 回大廳保留勝場
    await act(g, 0, 'rematch');
    eq(room.phase, 'lobby', 'rematch 回大廳');
    eq(room.players.length, 2, 'rematch 保留玩家');
    eq(room.wins[room.players[1].id], 1, 'rematch 保留勝場');
    await act(g, 0, 'start');
    eq(room.players[0].cash, 1500, '重開起始資金 1500');
    eq(room.phase, 'playing', '重開後進行中');

    // 破產給銀行: 地產歸還
    const g3 = await makeGame(3, 0);
    const room3 = g3.room;
    resetGame(room3, 1000);
    room3.players[0].cash = 0;
    give(room3, 0, 6, 2, false);
    room3.players[0].position = 1;
    srv.setNextDice(room3, [1, 2]); // -> 4 所得稅 200
    await act(g3, 0, 'roll');
    eq(room3.pending && room3.pending.type, 'debt', '欠銀行進入債務');
    eq(room3.pending.creditorIdx, -1, '債權人是銀行');
    await act(g3, 0, 'bankrupt');
    eq(room3.boardState[6].owner, -1, '地產歸還銀行');
    eq(room3.boardState[6].houses, 0, '建築移除');
    eq(room3.boardState[6].mortgaged, false, '抵押解除');
    eq(room3.phase, 'playing', '還有兩人存活繼續遊戲');
    eq(room3.currentIdx, 1, '破產後換下一位');
  }

  console.log('== 回合上限淨資產決勝 ==');
  {
    const g = await makeGame(2, 0);
    const room = g.room;
    resetGame(room, 1000);
    give(room, 0, 39); // 淨資產 1400
    room.players[1].cash = 500;
    room.round = srv.MAX_ROUNDS;
    setTurn(room, 1, 'postRoll');
    await act(g, 1, 'end-turn');
    eq(room.phase, 'finished', '滿 60 回合結束');
    eq(room.winnerIdx, 0, '淨資產高者獲勝');
    const st = await state(g, 0);
    eq(st.players[0].netWorth, 1400, 'state 顯示淨資產');
    eq(st.winnerIdx, 0, 'state 顯示贏家');
  }

  console.log('== state 個人化 ==');
  {
    const g = await makeGame(2, 1);
    const st = await state(g, 0);
    eq(st.you.index, 0, 'you.index');
    eq(st.you.legal.canRoll, true, 'legal.canRoll');
    eq(st.board.length, 40, 'state board 40 格');
    eq(st.players.length, 3, 'state players');
    assert(Array.isArray(st.log) && st.log.length > 0, 'state log');
    const st1 = await state(g, 1);
    eq(st1.you.legal.canRoll, false, '非自己回合 canRoll false');
  }

  console.log('== client.html 檢查 ==');
  {
    const html = fs.readFileSync(path.join(__dirname, 'client.html'), 'utf8');
    assert(html.includes('<title>地產大亨'), 'client 標題含地產大亨');
    assert(!/fetch\(\s*['"]\//.test(html), 'client fetch 使用相對路徑');
    assert(html.includes('api/rooms'), 'client 使用 api/rooms 相對路徑');
    assert(html.includes('1500'), 'client 輪詢 1.5 秒');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert(scripts.length >= 1, 'client 有 inline script');
    let syntaxOk = true;
    try { for (const s of scripts) new Function(s); } catch (e) { syntaxOk = false; console.error(e); }
    assert(syntaxOk, 'client inline JS 語法正確');
  }

  console.log('== 整局 API 對戰 (1 真人腳本 + 2 AI) ==');
  {
    const g = await makeGame(1, 2);
    srv.setAIDelay(g.room, 1);
    let iterations = 0;
    const deadline = Date.now() + 90000;
    let finalState = null;
    while (Date.now() < deadline && iterations < 8000) {
      iterations++;
      const st = await state(g, 0);
      finalState = st;
      if (st.phase === 'finished') break;
      const me = st.players[st.you.index];
      const legal = st.you.legal;
      if (legal.tradeResponder) {
        await act(g, 0, 'trade-respond', { accept: false });
      } else if (legal.canBuy) {
        const space = st.board[st.pending.spaceIdx];
        await act(g, 0, me.cash >= space.price ? 'buy' : 'decline');
      } else if (legal.inDebt) {
        if (me.cash >= st.pending.amount) {
          await act(g, 0, 'pay-debt');
        } else {
          // 賣建築或抵押籌錢, 都不行就破產
          let raised = false;
          for (const idx of me.properties) {
            const s = st.board[idx];
            if (s.type === 'street' && s.houses > 0) {
              const r = await act(g, 0, 'sell-building', { spaceIdx: idx });
              if (r.status === 200) { raised = true; break; }
            }
          }
          if (!raised) {
            for (const idx of me.properties) {
              if (!st.board[idx].mortgaged) {
                const r = await act(g, 0, 'mortgage', { spaceIdx: idx });
                if (r.status === 200) { raised = true; break; }
              }
            }
          }
          if (!raised) await act(g, 0, 'bankrupt');
        }
      } else if (legal.canJailChoice) {
        if (me.jailCards && me.cash <= 100) await act(g, 0, 'use-jail-card');
        else if (me.cash > 100) await act(g, 0, 'pay-jail');
        else await act(g, 0, 'roll-jail');
      } else if (legal.canRoll) {
        await act(g, 0, 'roll');
      } else if (legal.canEndTurn) {
        await act(g, 0, 'end-turn');
      } else {
        await sleep(20);
      }
    }
    assert(finalState && finalState.phase === 'finished',
      '整局完成 (iterations=' + iterations + ', round=' + (finalState && finalState.round) + ')');
    if (finalState) {
      assert(finalState.winnerIdx >= 0, '有贏家');
      assert(finalState.players.every(p => p.bankrupt || p.cash >= 0), '存活玩家現金不為負');
      const seen = new Set();
      let unique = true;
      for (const p of finalState.players) {
        for (const idx of p.properties) {
          if (seen.has(idx)) unique = false;
          seen.add(idx);
        }
      }
      assert(unique, '地產擁有權不重複');
      console.log('  整局結果: 第 ' + finalState.round + ' 回合, 贏家 ' +
        finalState.players[finalState.winnerIdx].name +
        ', 淨資產 ' + finalState.players.map(p => p.netWorth).join('/'));
    }
  }

  server.close();
  console.log('\n結果: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
