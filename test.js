// 自動化測試：啟動伺服器 -> 建房/加入/AI -> 以 API 隨機合法放置打完整局 -> 斷言
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const path = require('path');

const PORT = 8799;
const BASE = 'http://127.0.0.1:' + PORT;
const DIRS = [{dx:0,dy:-1},{dx:1,dy:0},{dx:0,dy:1},{dx:-1,dy:0}];
const OPP = [2,3,0,1];
const key = (x,y) => x + ',' + y;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(method, p, body, expectFail) {
  const res = await fetch(BASE + p, { method, headers: {'Content-Type':'application/json'}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!expectFail && !res.ok) throw new Error(method + ' ' + p + ' -> ' + res.status + ' ' + JSON.stringify(data));
  return { status: res.status, data };
}
function rotE(e,r){ return (e+r)%4; }
function rotatedEdges(type, r){ const o=[null,null,null,null]; for(let i=0;i<4;i++) o[rotE(i,r)]=type.edges[i]; return o; }
function rotatedSegs(type, r){ return type.segments.map(s=>({type:s.type, edges:s.edges.map(e=>rotE(e,r))})); }
function placementLegal(bm, types, typeId, x, y, r){
  if (bm.has(key(x,y))) return false;
  const edges = rotatedEdges(types[typeId], r);
  let adj=false;
  for (let d=0;d<4;d++){ const n=bm.get(key(x+DIRS[d].dx,y+DIRS[d].dy)); if(!n) continue; adj=true; if(edges[d]!==rotatedEdges(types[n.type],n.rotation)[OPP[d]]) return false; }
  return adj;
}
function legalPlacements(state){
  const bm = new Map(state.board.map(t=>[key(t.x,t.y),t]));
  const out=[];
  const cand=new Set();
  for (const t of state.board) for(let d=0;d<4;d++){ const cx=t.x+DIRS[d].dx, cy=t.y+DIRS[d].dy; if(!bm.has(key(cx,cy))) cand.add(key(cx,cy)); }
  for (const k of cand){ const [x,y]=k.split(',').map(Number); for(let r=0;r<4;r++) if(placementLegal(bm,state.tileTypes,state.currentTile,x,y,r)) out.push({x,y,rotation:r}); }
  return out;
}
function computeFeatures(bm, types){
  const parent=new Map(), segOf=new Map();
  const find=a=>{while(parent.get(a)!==a){parent.set(a,parent.get(parent.get(a)));a=parent.get(a);}return a;};
  const union=(a,b)=>{a=find(a);b=find(b);if(a!==b)parent.set(a,b);};
  for (const t of bm.values()){ const k=key(t.x,t.y); rotatedSegs(types[t.type],t.rotation).forEach((s,i)=>{parent.set(k+'|'+i,k+'|'+i);segOf.set(k+'|'+i,{type:s.type,edges:s.edges,k});}); }
  for (const t of bm.values()){ const k=key(t.x,t.y); rotatedSegs(types[t.type],t.rotation).forEach((s,i)=>{ for(const d of s.edges){ const nk=key(t.x+DIRS[d].dx,t.y+DIRS[d].dy); const n=bm.get(nk); if(!n)continue; rotatedSegs(types[n.type],n.rotation).forEach((ns,j)=>{ if(ns.type===s.type&&ns.edges.includes(OPP[d])) union(k+'|'+i,nk+'|'+j); }); } }); }
  const groups=new Map();
  for (const id of parent.keys()){ const r=find(id); if(!groups.has(r))groups.set(r,[]); groups.get(r).push(id); }
  const feats=[];
  for (const ids of groups.values()){ const tiles=new Set(),nodes=[],meeples=[]; for(const id of ids){ const info=segOf.get(id); tiles.add(info.k); const seg=Number(id.split('|')[1]); nodes.push({k:info.k,seg}); for(const m of bm.get(info.k).meeples) if(m.seg===seg) meeples.push(m);} feats.push({kind:segOf.get(ids[0]).type,tiles,nodes,meeples}); }
  return feats;
}
function meepleOptions(state, pl, playerId){
  const bm = new Map(state.board.map(t=>[key(t.x,t.y),{...t,meeples:[...t.meeples]}]));
  bm.set(key(pl.x,pl.y), {x:pl.x,y:pl.y,type:state.currentTile,rotation:pl.rotation,meeples:[]});
  const feats = computeFeatures(bm, state.tileTypes);
  const type = state.tileTypes[state.currentTile];
  const opts=[];
  type.segments.forEach((s,i)=>{ const f=feats.find(f=>f.nodes.some(n=>n.k===key(pl.x,pl.y)&&n.seg===i)); if(f&&f.meeples.length===0) opts.push(i); });
  if (type.monastery) opts.push('monastery');
  return opts;
}
function checkMeepleConservation(state){
  for (const p of state.players){
    const onBoard = state.board.reduce((s,t)=>s+t.meeples.filter(m=>m.playerId===p.id).length,0);
    assert.strictEqual(p.meeplesLeft + onBoard, 7, '米寶守恆失敗: ' + p.name + ' left=' + p.meeplesLeft + ' onBoard=' + onBoard);
  }
}
async function getState(code, token){ const {data} = await api('GET', '/api/rooms/'+code+'/state?token='+token); return data; }

async function playGame(code, tokensById, label){
  let state = await getState(code, Object.values(tokensById)[0]);
  let steps = 0;
  while (state.phase === 'playing'){
    assert.ok(steps++ < 600, label + ': 步數超過上限，疑似卡住');
    checkMeepleConservation(state);
    const curId = state.currentPlayerId;
    const token = tokensById[curId];
    if (!token){ await sleep(350); state = await getState(code, Object.values(tokensById)[0]); continue; } // AI 回合
    const placements = legalPlacements(state);
    assert.ok(placements.length > 0, label + ': 目前板塊應有合法放置（伺服器應已棄牌）');
    const pl = placements[Math.floor(Math.random()*placements.length)];
    const me = state.players.find(p=>p.id===curId);
    let meeple = null;
    if (me.meeplesLeft > 0 && Math.random() < 0.6){
      const opts = meepleOptions(state, pl, curId);
      if (opts.length) meeple = opts[Math.floor(Math.random()*opts.length)];
    }
    await api('POST', '/api/rooms/'+code+'/place', { token, x:pl.x, y:pl.y, rotation:pl.rotation, meeple });
    state = await getState(code, token);
  }
  return state;
}

async function main(){
  const server = spawn('node', [path.join(__dirname,'server.js')], { env: {...process.env, PORT: String(PORT)}, stdio: ['ignore','pipe','pipe'] });
  let serverLog = '';
  server.stdout.on('data', d => serverLog += d);
  server.stderr.on('data', d => serverLog += d);
  try {
    // 等伺服器起來
    for (let i=0;i<50;i++){ try { const r = await fetch(BASE+'/api/health'); if (r.ok) break; } catch {} await sleep(100); }
    const home = await fetch(BASE + '/');
    assert.strictEqual(home.status, 200, '首頁應回 200');
    const html = await home.text();
    assert.ok(html.includes('卡卡頌'), '首頁應包含遊戲標題');

    // ---- 情境 1: 房主 + 朋友 + 1 AI ----
    const created = (await api('POST', '/api/rooms', { nickname:'Host' })).data;
    assert.ok(/^[A-Z2-9]{5}$/.test(created.roomCode), '房間代碼格式');
    const code = created.roomCode;
    const guest = (await api('POST', '/api/rooms/'+code+'/join', { nickname:'Guest' })).data;
    await api('POST', '/api/rooms/'+code+'/ai', { token: created.token });
    let state = await getState(code, created.token);
    assert.strictEqual(state.players.length, 3, '應有 3 位玩家');
    const totalFromTypes = state.tileTypes.reduce((s,t)=>s+t.count,0) + 1;
    assert.strictEqual(totalFromTypes, 72, '板塊總數應為 72');
    assert.strictEqual(state.totalTiles, 72);
    await api('POST', '/api/rooms/'+code+'/start', { token: created.token });
    state = await getState(code, created.token);
    assert.strictEqual(state.phase, 'playing');
    assert.strictEqual(state.board.length, 1, '起始板塊應在棋盤上');

    // 非回合玩家放置應被拒
    const curId = state.currentPlayerId;
    const otherToken = curId === created.playerId ? guest.token : created.token;
    const oot = await api('POST', '/api/rooms/'+code+'/place', { token: otherToken, x:1, y:0, rotation:0, meeple:null }, true);
    assert.ok(oot.status >= 400, '非回合放置應回錯誤，實際 ' + oot.status);
    // 非法放置應被拒
    const curToken = curId === created.playerId ? created.token : guest.token;
    const illegal = await api('POST', '/api/rooms/'+code+'/place', { token: curToken, x:999, y:999, rotation:0, meeple:null }, true);
    assert.ok(illegal.status >= 400, '非法放置應回錯誤，實際 ' + illegal.status);

    const tokens = { [created.playerId]: created.token, [guest.playerId]: guest.token };
    state = await playGame(code, tokens, '情境1');
    assert.strictEqual(state.phase, 'finished', '情境1 應打完');
    for (const p of state.players) assert.ok(Number.isFinite(p.score), '分數應為數字: ' + p.name);
    assert.strictEqual(state.board.length + state.discarded, 72, '已放置＋棄牌應＝72，實際 ' + state.board.length + '+' + state.discarded);
    checkMeepleConservation(state);
    console.log('情境1 完成: 棋盤 ' + state.board.length + ' 張, 棄牌 ' + state.discarded + ' 張, 分數 ' + state.players.map(p=>p.name+'='+p.score).join(', '));

    // ---- 情境 2: 房主 + 3 AI（房主隨機代打） ----
    const c2 = (await api('POST', '/api/rooms', { nickname:'Solo' })).data;
    for (let i=0;i<3;i++) await api('POST', '/api/rooms/'+c2.roomCode+'/ai', { token: c2.token });
    await api('POST', '/api/rooms/'+c2.roomCode+'/start', { token: c2.token });
    const s2 = await playGame(c2.roomCode, { [c2.playerId]: c2.token }, '情境2');
    assert.strictEqual(s2.phase, 'finished', '情境2 應打完');
    assert.strictEqual(s2.board.length + s2.discarded, 72, '情境2 已放置＋棄牌應＝72');
    checkMeepleConservation(s2);
    console.log('情境2 完成: 棋盤 ' + s2.board.length + ' 張, 棄牌 ' + s2.discarded + ' 張, 分數 ' + s2.players.map(p=>p.name+'='+p.score).join(', '));

    // rematch 回大廳
    await api('POST', '/api/rooms/'+c2.roomCode+'/rematch', { token: c2.token });
    const s3 = await getState(c2.roomCode, c2.token);
    assert.strictEqual(s3.phase, 'lobby', 'rematch 後應回大廳');
    console.log('rematch 驗證完成');

    console.log('\n全部測試通過 ✔');
  } finally {
    server.kill();
    if (process.exitCode) console.log('--- server log ---\n' + serverLog);
  }
}
main().then(()=>process.exit(0)).catch(e=>{ console.error('測試失敗:', e); process.exit(1); });
