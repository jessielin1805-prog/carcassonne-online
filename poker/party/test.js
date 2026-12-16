'use strict';
process.env.PARTY_FAST = '1';
const http = require('http');
const assert = require('assert');
const { createHandler, _internals } = require('./server.js');
const { GAMES, MECHANICS } = _internals;

/* ---------- unit: catalogue ---------- */
assert.strictEqual(GAMES.length, 80, 'exactly 80 minigames');
assert.strictEqual(new Set(GAMES.map(g => g.name)).size, 80, 'unique names');
assert.strictEqual(new Set(GAMES.map(g => g.id)).size, 80, 'unique ids');
const mechCounts = {};
for (const g of GAMES) {
  assert.ok(MECHANICS[g.mechanic], 'valid mechanic ' + g.mechanic);
  assert.ok(g.name && g.how && g.type && g.duration >= 8 && g.maxScore > 0, 'fields ' + g.id);
  mechCounts[g.mechanic] = (mechCounts[g.mechanic] || 0) + 1;
}
assert.strictEqual(Object.keys(mechCounts).length, 16, '16 mechanics');
for (const [m, c] of Object.entries(mechCounts)) assert.strictEqual(c, 5, m + ' has 5 variants');
console.log('unit catalogue OK: 80 games, 16 mechanics x5');

/* ---------- HTTP party-mode simulation ---------- */
const server = http.createServer(createHandler());
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function call(port, method, path, body) {
  const r = await fetch(`http://127.0.0.1:${port}/${path}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json();
  assert.ok(r.ok, `${method} ${path} -> ${r.status} ${JSON.stringify(d)}`);
  return d;
}
(async () => {
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  try {
    const list = await call(port, 'GET', 'api/minigames');
    assert.strictEqual(list.games.length, 80);

    // 4 humans + AI fill to 6 (>=4 players supported)
    const host = await call(port, 'POST', 'api/rooms', { nickname: '房主' });
    const code = host.roomCode;
    const humans = [host];
    for (const name of ['小明', '小華', '阿珍']) {
      humans.push(await call(port, 'POST', `api/rooms/${code}/join`, { nickname: name }));
    }
    let st = await call(port, 'POST', `api/rooms/${code}/ai`, { token: host.token, fillTo: 6 });
    assert.strictEqual(st.players.length, 6, '4 humans + 2 AI');
    assert.strictEqual(st.players.filter(p => p.isAI).length, 2);

    // party mode: 5 rounds
    st = await call(port, 'POST', `api/rooms/${code}/start`, { token: host.token, mode: 'party', rounds: 5 });
    assert.strictEqual(st.phase, 'playing');
    assert.strictEqual(st.totalRounds, 5);
    const seenMechanics = new Set();
    for (let round = 0; round < 5; round++) {
      assert.strictEqual(st.phase, 'playing', 'round ' + round + ' playing');
      assert.ok(st.currentGame && st.challenge, 'game + challenge present');
      seenMechanics.add(st.currentGame.mechanic);
      await sleep(80); // past countdown (PARTY_FAST)
      for (let i = 0; i < humans.length; i++) {
        // graded mechanics take answers; action mechanics take a capped score
        st = await call(port, 'POST', `api/rooms/${code}/submit`, {
          token: humans[i].token, score: 99999, answers: [0, 1, 2, 3, 0, 1, 2, 3],
        });
      }
      assert.ok(st.phase === 'results' || st.phase === 'finished', 'round scored, phase=' + st.phase);
      assert.strictEqual(st.results.length, 6, 'all 6 ranked');
      for (const r of st.results) {
        assert.ok(r.score <= st.currentGame.maxScore, 'score capped at maxScore');
        assert.ok(r.points >= 1 && r.points <= 10, 'placement points sane');
      }
      const sorted = [...st.results].sort((a, b) => b.score - a.score);
      assert.deepStrictEqual(st.results.map(r => r.score), sorted.map(r => r.score), 'results sorted');
      if (round < 4) st = await call(port, 'POST', `api/rooms/${code}/next`, { token: host.token });
    }
    assert.strictEqual(st.phase, 'finished', 'party finished after 5 rounds');
    assert.strictEqual(st.history.length, 5, '5 rounds in history');
    const totalCoins = st.ranking.reduce((s, r) => s + r.coins, 0);
    assert.ok(totalCoins > 0, 'coins accumulated: ' + totalCoins);
    for (let i = 1; i < st.ranking.length; i++) {
      assert.ok(st.ranking[i - 1].coins >= st.ranking[i].coins, 'ranking sorted by coins');
    }
    console.log('party mode OK: 5 rounds, mechanics seen=' + [...seenMechanics].join(',') + ', totalCoins=' + totalCoins);

    // single-game mode + anti-cheat caps (mash rate, reaction floor)
    st = await call(port, 'POST', `api/rooms/${code}/next`, { token: host.token }); // back to lobby
    assert.strictEqual(st.phase, 'lobby');
    const mash = GAMES.find(g => g.mechanic === 'mash');
    st = await call(port, 'POST', `api/rooms/${code}/start`, { token: host.token, mode: 'single', gameId: mash.id });
    await sleep(80);
    for (const h of humans) {
      st = await call(port, 'POST', `api/rooms/${code}/submit`, { token: h.token, score: 100000 });
    }
    assert.strictEqual(st.phase, 'finished');
    for (const r of st.results.filter(r => !r.isAI)) {
      assert.ok(r.score <= 25, 'mash rate cap applied, got ' + r.score);
    }
    console.log('single mode + anti-cheat caps OK');

    // guess mechanic hint endpoint
    st = await call(port, 'POST', `api/rooms/${code}/next`, { token: host.token });
    const guess = GAMES.find(g => g.mechanic === 'guess');
    st = await call(port, 'POST', `api/rooms/${code}/start`, { token: host.token, mode: 'single', gameId: guess.id });
    await sleep(80);
    const hint = await call(port, 'POST', `api/rooms/${code}/guess`, { token: host.token, round: 0, value: 1 });
    assert.ok(['hit', 'higher', 'lower'].includes(hint.hint), 'guess hint works');
    for (const h of humans) st = await call(port, 'POST', `api/rooms/${code}/submit`, { token: h.token, score: 0 });
    assert.strictEqual(st.phase, 'finished');
    console.log('guess hint endpoint OK');
    console.log('ALL TESTS PASSED');
  } finally {
    server.close();
  }
})().catch(e => { console.error(e); server.close(); process.exit(1); });
