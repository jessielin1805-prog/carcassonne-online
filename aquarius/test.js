// 水瓶座測試：單元 + API 完整比賽
process.env.AQUARIUS_AI_DELAY_MS = '5';
const assert = require('assert');
const http = require('http');
const { createHandler, _internals: I } = require('./server.js');
let passed = 0;
function ok(cond, msg) { assert(cond, msg); passed++; }
function card(kind, layout, panels, action) {
  return { uid: 't' + Math.random().toString(36).slice(2), kind, layout, panels: panels || [], action: action || null };
}
const E = (c, x, y, rot) => ({ card: c, x, y, rot: rot || 0 });

// 牌組組成
{
  const deck = I.buildDeck();
  ok(deck.length === 74, '牌組 74 張');
  ok(deck.filter(c => c.kind === 'element').length === 55, '元素牌 55');
  ok(deck.filter(c => c.kind === 'action').length === 18, '行動牌 18');
  ok(deck.filter(c => c.kind === 'wild').length === 1, '萬用 1');
  for (const el of I.ELEMENTS) {
    const n = deck.filter(c => c.kind === 'element').reduce((s, c) => s + c.panels.filter(p => p === el).length, 0);
    ok(n === 29, el + ' 面板總數 29（實際 ' + n + '）');
  }
  for (const a of I.ACTIONS) ok(deck.filter(c => c.action === a).length === 3, a + ' x3');
}
// 放置合法性：單格相接、旋轉、斜格
{
  const layout = [E(card('element', 'single', ['fire']), 0, 0)];
  ok(I.legalPlacements(layout, card('element', 'single', ['fire'])).length === 4, '同元素單格四邊可放');
  ok(I.legalPlacements(layout, card('element', 'single', ['water'])).length === 0, '異元素單格不可放');
  ok(I.legalPlacements(layout, card('wild', 'single', ['wild'])).length === 4, '萬用任意相鄰可放');
  // 橫雙格 fire/water：fire 在上，放在中央 fire 的東邊，旋轉讓 fire 朝西才合法
  const h = card('element', 'h2', ['fire', 'water']);
  ok(I.matchCount(layout, h, 1, 0, 0) >= 1, 'h2 原方向西側上半為 fire 可接');
  ok(I.matchCount(layout, h, 1, 0, 1) === 0, 'h2 旋轉 90 後西側為 water 不可接');
  // 斜格 d2a fire(左上三角)/water：放東邊時西側全段 fire
  const d = card('element', 'd2a', ['fire', 'water']);
  ok(I.matchCount(layout, d, 1, 0, 0) === 1, '斜格三角以全邊相接（1 對）');
  ok(I.matchCount(layout, d, -1, 0, 0) === 0, '斜格東側為 water，不接 fire');
}
// 群組計數：四格內部相鄰、萬用橋接、獎勵對數
{
  // 兩張 quad 並排，fire 面板跨牌相連
  const q1 = card('element', 'quad', ['fire', 'earth', 'air', 'water']); // TL fire TR earth BL air BR water
  const q2 = card('element', 'quad', ['earth', 'fire', 'water', 'air']);
  let sizes = I.groupSizes([E(q1, 0, 0), E(q2, 1, 0)]);
  ok(sizes.fire === 1, 'quad fire 未相接各自 1');
  const q3 = card('element', 'quad', ['fire', 'earth', 'fire', 'water']); // TL+BL fire 內部相鄰
  sizes = I.groupSizes([E(q3, 0, 0)]);
  ok(sizes.fire === 2, 'quad 內部上下 fire 相連 =2');
  // 萬用橋接兩張 fire 單格
  const layout = [E(card('element', 'single', ['fire']), 0, 0),
                  E(card('wild', 'single', ['wild']), 1, 0),
                  E(card('element', 'single', ['fire']), 2, 0)];
  ok(I.groupSizes(layout).fire === 3, '萬用橋接 fire 群 =3（含萬用）');
  ok(I.groupSizes(layout).water === 1, '萬用單獨算 water 群 =1');
  // 獎勵：quad 放在兩張牌之間接上 2 對
  const base = [E(card('element', 'single', ['fire']), 0, 0), E(card('element', 'single', ['earth']), 1, 1)];
  const qq = card('element', 'quad', ['earth', 'fire', 'air', 'water']);
  // 放 (1,0)：西接 fire 單格（TL earth/TR fire... 西側 TL/BL=earth/air 不接）換排列驗證 matchCount>=2 的構造：
  const qq2 = card('element', 'quad', ['fire', 'earth', 'air', 'earth']); // TL fire BL air BR earth
  const m = I.matchCount(base, qq2, 1, 0, 0); // 西:TL fire 接 fire；南:BL air/BR earth 接 earth 單格
  ok(m === 2, '同時接上 2 對面板（獎勵抽 1）實際 ' + m);
}
// 連通性
{
  ok(I.layoutConnected([E(card('element','single',['fire']),0,0), E(card('element','single',['fire']),1,0)]), '相鄰連通');
  ok(!I.layoutConnected([E(card('element','single',['fire']),0,0), E(card('element','single',['fire']),2,0)]), '分離不連通');
  ok(!I.layoutConnected([E(card('element','single',['fire']),0,0), E(card('element','single',['fire']),1,1)]), '對角不連通');
}
// 行動牌效果（直接操作房間）
function freshRoom(nPlayers) {
  const { room, host } = I.newRoom('測試員');
  for (let i = 1; i < nPlayers; i++) I.addPlayer(room, 'AI' + i, true);
  room.round = 1; I.startRound(room);
  room.turnIdx = 0;
  return { room, host };
}
{
  // 交換目標 / 輪轉目標 / 交換手牌 / 洗牌重發
  let { room, host } = freshRoom(3);
  const other = room.players[1];
  const g0 = host.goal, g1 = other.goal;
  host.hand = [card('action', null, [], 'tradeGoals')];
  I.playAction(room, host, host.hand[0].uid, { targetPlayerId: other.id });
  ok(host.goal === g1 && other.goal === g0, '交換目標生效');
  ({ room, host } = freshRoom(3));
  const goalsBefore = room.players.map(p => p.goal);
  host.hand = [card('action', null, [], 'rotateGoals')];
  I.playAction(room, host, host.hand[0].uid, { direction: 'left' });
  ok(room.players[1].goal === goalsBefore[0] && room.players[0].goal === goalsBefore[2], '輪轉目標往下一位');
  ({ room, host } = freshRoom(3));
  host.hand = [card('action', null, [], 'tradeHands')];
  const otherHand = room.players[1].hand.slice();
  I.playAction(room, host, host.hand[0].uid, { targetPlayerId: room.players[1].id });
  ok(host.hand.length === otherHand.length && host.hand[0] === otherHand[0], '交換手牌生效');
  ({ room, host } = freshRoom(3));
  host.hand.push(card('action', null, [], 'shuffleHands'));
  const totalBefore = room.players.reduce((s, p) => s + p.hand.length, 0) - 1;
  I.playAction(room, host, host.hand[host.hand.length - 1].uid, {});
  ok(room.players.reduce((s, p) => s + p.hand.length, 0) === totalBefore + 1, '洗牌重發總張數守恆（+下一位抽牌）');
  // 拿回一張：斷開拒絕、合法收回
  ({ room, host } = freshRoom(2));
  room.layout = [E(card('element','single',['fire']),0,0), E(card('element','single',['fire']),1,0), E(card('element','single',['fire']),2,0)];
  host.hand = [card('action', null, [], 'zapCard')];
  assert.throws(() => I.playAction(room, host, host.hand[0].uid, { targetUid: room.layout[1].card.uid }), /斷開/);
  passed++;
  const zapUid = room.layout[2].card.uid;
  I.playAction(room, host, host.hand[0].uid, { targetUid: zapUid });
  ok(host.hand.some(c => c.uid === zapUid) && room.layout.length === 2, '拿回一張收回手牌');
  // 移動一張：斷開拒絕
  ({ room, host } = freshRoom(2));
  room.layout = [E(card('element','single',['fire']),0,0), E(card('element','single',['fire']),1,0), E(card('element','single',['fire']),2,0)];
  host.hand = [card('action', null, [], 'moveCard')];
  assert.throws(() => I.playAction(room, host, host.hand[0].uid, { targetUid: room.layout[1].card.uid }), /斷開/);
  passed++;
  // 目標保密：他人 state 看不到我的目標
  ({ room, host } = freshRoom(3));
  const st = I.publicState(room, room.players[1]);
  ok(st.players.find(p => p.id === host.id).goal === null, '他人目標保密');
  ok(st.myGoal === room.players[1].goal, '自己看得到目標');
  // 連成 7 獲勝
  ({ room, host } = freshRoom(2));
  host.goal = 'fire';
  room.layout = [];
  for (let i = 0; i < 6; i++) room.layout.push(E(card('element','single',['fire']), i, 0));
  host.hand = [card('element','single',['fire'])];
  I.playElement(room, host, host.hand[0].uid, 6, 0, 0);
  ok(room.phase === 'roundEnd' && room.winners.includes(host.id), '連成 7 格贏局');
  ok(host.score === 5, '贏家得 5 分');
}
// API 完整比賽：1 真人隨機合法 + 2 AI
async function apiMatch() {
  const server = http.createServer(createHandler());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (p, b) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
    return { status: r.status, data: await r.json() };
  };
  const get = async p => (await fetch(base + p)).json();
  const home = await (await fetch(base + '/')).text();
  ok(home.includes('水瓶座'), '首頁標題');
  let { data } = await post('/api/rooms', { nickname: '真人玩家' });
  const code = data.roomCode, token = data.token;
  await post('/api/rooms/' + code + '/ai', { token });
  await post('/api/rooms/' + code + '/ai', { token });
  let st = (await post('/api/rooms/' + code + '/start', { token })).data;
  ok(st.players.length === 3, '3 人開局');
  let steps = 0, illegalChecked = false;
  while (st.phase !== 'matchEnd' && steps < 4000) {
    steps++;
    if (st.phase === 'roundEnd') { st = (await post('/api/rooms/' + code + '/next-round', { token })).data; continue; }
    if (st.turnPlayerId !== st.myId) { await new Promise(r => setTimeout(r, 15)); st = await get('/api/rooms/' + code + '/state?token=' + token); continue; }
    // 守恆：手牌+版面+牌堆+棄牌+AI手牌 = 74
    const total = st.myHand.length + st.layout.length + st.deckCount + st.discardCount +
      st.players.filter(p => p.id !== st.myId).reduce((s, p) => s + p.handCount, 0);
    assert.strictEqual(total, 74, '牌張守恆 74（實際 ' + total + '）');
    if (!illegalChecked) {
      const bad = await post('/api/rooms/' + code + '/play', { token, cardUid: '不存在', x: 99, y: 99, rot: 0 });
      ok(bad.status >= 400, '非法出牌被拒');
      illegalChecked = true;
    }
    // 隨機合法行動
    const options = [];
    for (const c of st.myHand) {
      if (c.kind !== 'action') for (const mv of (st.legalPlacements[c.uid] || [])) options.push({ type: 'play', cardUid: c.uid, ...mv });
    }
    if (options.length && Math.random() < 0.85) {
      const o = options[Math.floor(Math.random() * options.length)];
      st = (await post('/api/rooms/' + code + '/play', { token, cardUid: o.cardUid, x: o.x, y: o.y, rot: o.rot })).data;
    } else {
      const act = st.myHand.find(c => c.kind === 'action');
      if (act && Math.random() < 0.7) {
        const others = st.players.filter(p => p.id !== st.myId);
        const body = { token, cardUid: act.uid, targetPlayerId: others[0].id, direction: 'left', targetUid: st.layout[st.layout.length - 1].card.uid };
        const r = await post('/api/rooms/' + code + '/action', body);
        if (r.status === 200) {
          st = r.data;
          if (st.pendingMove) {
            if (st.pendingMove.dests.length) {
              const d = st.pendingMove.dests[0];
              st = (await post('/api/rooms/' + code + '/move-dest', { token, x: d.x, y: d.y, rot: d.rot })).data;
            } else st = (await post('/api/rooms/' + code + '/cancel-pending', { token })).data;
          }
          continue;
        }
      }
      if (options.length) {
        const o = options[0];
        st = (await post('/api/rooms/' + code + '/play', { token, cardUid: o.cardUid, x: o.x, y: o.y, rot: o.rot })).data;
      } else if (st.canDiscard && st.myHand.length) {
        st = (await post('/api/rooms/' + code + '/discard', { token, cardUid: st.myHand[0].uid })).data;
      } else {
        await new Promise(r => setTimeout(r, 15));
        st = await get('/api/rooms/' + code + '/state?token=' + token);
      }
    }
  }
  ok(st.phase === 'matchEnd', '比賽完成（' + steps + ' 步）');
  const ranking = st.players.slice().sort((a, b) => b.score - a.score);
  console.log('最終比分：' + ranking.map(p => p.name + ' ' + p.score).join('、'));
  server.close();
}
apiMatch().then(() => console.log('全部測試通過，共 ' + passed + ' 項斷言'))
  .catch(e => { console.error('測試失敗：', e); process.exit(1); });
