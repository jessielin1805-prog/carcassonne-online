'use strict';
process.env.AI_DELAY_MS = '0';
const http = require('http');
const assert = require('assert');
const { createHandler, _internals } = require('./server.js');
const { genBoard, longestRoad } = _internals;

/* ---------- unit: board ---------- */
for (let i = 0; i < 30; i++) {
  const b = genBoard();
  assert.strictEqual(b.hexes.length, 19, '19 hexes');
  assert.strictEqual(b.vertices.length, 54, '54 vertices, got ' + b.vertices.length);
  assert.strictEqual(b.edges.length, 72, '72 edges, got ' + b.edges.length);
  const terr = {};
  b.hexes.forEach(h => terr[h.terrain] = (terr[h.terrain] || 0) + 1);
  assert.deepStrictEqual(terr, { forest: 4, pasture: 4, fields: 4, hills: 3, mountains: 3, desert: 1 });
  const toks = b.hexes.filter(h => h.number).map(h => h.number).sort((a, c) => a - c);
  assert.deepStrictEqual(toks, [2,3,3,4,4,5,5,6,6,8,8,9,9,10,10,11,11,12]);
  const adj = (a, c) => Math.max(Math.abs(a.q-c.q), Math.abs(a.r-c.r), Math.abs(a.q+a.r-c.q-c.r)) === 1;
  for (const a of b.hexes) for (const c of b.hexes)
    if (a.id < c.id && adj(a, c)) assert.ok(!([6,8].includes(a.number) && [6,8].includes(c.number)), 'no adjacent 6/8');
  assert.strictEqual(b.hexes[b.robber].terrain, 'desert');
  const center = b.hexes.find(h => h.q === 0 && h.r === 0);
  assert.strictEqual(center.terrain, 'desert', 'desert in exact center');
  assert.strictEqual(b.robber, center.id, 'robber starts on center desert');
  const portEdges = b.edges.filter(e => e.port);
  assert.strictEqual(portEdges.length, 9, '9 ports, got ' + portEdges.length);
  assert.strictEqual(portEdges.filter(e => e.port === 'any').length, 4);
}
console.log('unit board OK');

/* ---------- unit: longest road ---------- */
{
  const b = genBoard();
  // walk a path of 6 edges
  const edgeRoad = {}; const used = new Set();
  let v = b.edges[0].v[0]; const pathEdges = [];
  for (let i = 0; i < 6; i++) {
    const e = b.vertices[v].edges.map(id => b.edges[id]).find(e => !used.has(e.id));
    assert.ok(e, 'path continues');
    used.add(e.id); pathEdges.push(e.id); edgeRoad[e.id] = 'P1';
    v = e.v[0] === v ? e.v[1] : e.v[0];
  }
  assert.strictEqual(longestRoad(b, edgeRoad, {}, 'P1'), 6, 'straight-ish path of 6');
  // opponent building blocks through-passage: two edges sharing a vertex
  const sharedV = b.vertices.find(v => v.edges.length >= 2);
  const twoEdges = {};
  twoEdges[sharedV.edges[0]] = 'P1'; twoEdges[sharedV.edges[1]] = 'P1';
  assert.strictEqual(longestRoad(b, twoEdges, {}, 'P1'), 2);
  const vb = {}; vb[sharedV.id] = { player: 'P2', type: 'settlement' };
  assert.strictEqual(longestRoad(b, twoEdges, vb, 'P1'), 1, 'opponent building breaks road');
  // branch: add extra edge at an endpoint vertex not in path
  const endV = b.edges[pathEdges[5]].v.find(x => x !== b.edges[pathEdges[4]].v[0] && x !== b.edges[pathEdges[4]].v[1]) ?? b.edges[pathEdges[5]].v[1];
  const branch = b.vertices[endV].edges.map(id => b.edges[id]).find(e => !used.has(e.id));
  if (branch) { edgeRoad[branch.id] = 'P1'; assert.strictEqual(longestRoad(b, edgeRoad, {}, 'P1'), 7); }
}
console.log('unit longest road OK');

/* ---------- API full game ---------- */
const server = http.createServer(createHandler());
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const api = async (path, body) => {
    const r = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    const d = await r.json().catch(() => ({}));
    return { status: r.status, d };
  };
  const { d: created } = await api('/api/rooms', { nickname: '測試員' });
  const code = created.roomCode, token = created.token;
  await api('/api/rooms/' + code + '/ai', { token });
  await api('/api/rooms/' + code + '/ai', { token });
  let { d: S } = await api('/api/rooms/' + code + '/start', { token });
  assert.strictEqual(S.players.length, 3);
  assert.strictEqual(S.phase, 'setup');

  // illegal: out-of-turn / bad vertex
  const bad = await api('/api/rooms/' + code + '/action', { token, type: 'roll' });
  assert.strictEqual(bad.status, 400, 'roll during setup rejected');

  const RES = ['wood','brick','sheep','wheat','ore'];
  const rnd = a => a[Math.floor(Math.random() * a.length)];
  let actions = 0, mainStreak = 0;
  while (S.phase !== 'finished' && actions < 6000) {
    actions++;
    const myTurn = S.currentId === S.youId;
    let acted = false;
    const doAct = async a => {
      const r = await api('/api/rooms/' + code + '/action', Object.assign({ token }, a));
      if (r.status === 200) { S = r.d; acted = true; }
      return r.status === 200;
    };
    if (S.phase === 'setup' && myTurn) {
      if (S.setupStep === 'settlement') await doAct({ type: 'placeSettlement', vertex: rnd(S.legal.settlements) });
      else await doAct({ type: 'placeRoad', edge: rnd(S.legal.roads) });
    } else if (S.phase === 'discard' && S.pendingDiscards[S.youId]) {
      const need = S.pendingDiscards[S.youId], cards = {};
      const pool = [];
      RES.forEach(r => { for (let i = 0; i < S.you.resources[r]; i++) pool.push(r); });
      for (let i = 0; i < need; i++) { const r = pool.splice(Math.floor(Math.random() * pool.length), 1)[0]; cards[r] = (cards[r] || 0) + 1; }
      await doAct({ type: 'discard', cards });
    } else if (S.phase === 'robber' && S.robberMover === S.youId) {
      const hexes = S.board.hexes.filter(h => h.id !== S.board.robber).map(h => h.id);
      await doAct({ type: 'moveRobber', hex: rnd(hexes) });
    } else if (S.phase === 'steal' && S.robberMover === S.youId) {
      await doAct({ type: 'steal', targetId: S.stealTargets[0] });
    } else if (S.phase === 'roll' && myTurn) {
      mainStreak = 0;
      await doAct({ type: 'roll' });
    } else if (S.phase === 'main' && myTurn) {
      mainStreak++;
      const afford = c => RES.every(r => S.you.resources[r] >= (c[r] || 0));
      const moves = [];
      if (afford({ wheat: 2, ore: 3 }) && S.legal.cities.length) moves.push(() => doAct({ type: 'buildCity', vertex: rnd(S.legal.cities) }));
      if (afford({ wood: 1, brick: 1, sheep: 1, wheat: 1 }) && S.legal.settlements.length) moves.push(() => doAct({ type: 'buildSettlement', vertex: rnd(S.legal.settlements) }));
      if (afford({ sheep: 1, wheat: 1, ore: 1 }) && S.devDeckCount) moves.push(() => doAct({ type: 'buyDev' }));
      if ((afford({ wood: 1, brick: 1 }) || S.freeRoads > 0) && S.legal.roads.length) moves.push(() => doAct({ type: 'buildRoad', edge: rnd(S.legal.roads) }));
      const playable = S.you.dev.find(d => d.playable);
      if (playable && Math.random() < 0.7) moves.push(() => {
        const a = { type: 'playDev', card: playable.type };
        if (playable.type === 'yearOfPlenty') a.picks = [rnd(RES), rnd(RES)];
        if (playable.type === 'monopoly') a.resource = rnd(RES);
        return doAct(a);
      });
      if (moves.length && mainStreak < 12 && Math.random() < 0.9) await rnd(moves)();
      else await doAct({ type: 'endTurn' });
    }
    if (!acted) {
      await sleep(15);
      const r = await api('/api/rooms/' + code + '/state?token=' + token);
      S = r.d;
    }
    // invariants
    if (S.board) {
      const bCount = Object.keys(S.board.buildings).length;
      assert.ok(bCount <= 27);
      for (const p of S.players) {
        assert.ok(p.roads <= 15 && p.settlements <= 5 && p.cities <= 4, 'piece limits');
        assert.ok(p.resourceCount >= 0);
      }
      RES.forEach(r => assert.ok(S.you.resources[r] >= 0, 'no negative resources'));
    }
  }
  assert.strictEqual(S.phase, 'finished', 'game finished within cap, phase=' + S.phase + ' turn=' + S.turnCount);
  const winner = S.players.find(p => p.id === S.winner);
  assert.ok(winner.vp >= 10, 'winner vp>=10 got ' + winner.vp);
  console.log('API full game OK: winner=' + winner.name + ' vp=' + winner.vp +
    ' turns=' + S.turnCount + ' actions=' + actions +
    ' scores=' + S.players.map(p => p.name + ':' + p.vp).join(', '));

  // illegal after finish
  const after = await api('/api/rooms/' + code + '/action', { token, type: 'roll' });
  assert.strictEqual(after.status, 400);
  server.close();
  console.log('ALL TESTS PASSED');
}
main().catch(e => { console.error(e); process.exit(1); });
