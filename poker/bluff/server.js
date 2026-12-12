// 吹牛 (Bluff / Cheat) — online multiplayer, zero dependencies.
// Exports createHandler() for mounting under a path prefix; run directly to listen.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RANK_LABEL = {1:'A',11:'J',12:'Q',13:'K'};
const rankLabel = r => RANK_LABEL[r] || String(r);
const nextRank = r => r % 13 + 1;
const AI_DELAY = parseInt(process.env.AI_DELAY_MS||'900',10);
const MAX_PLAYERS = 6, MIN_PLAYERS = 3, MAX_TURNS = 500, ROUNDS = 3;

const rooms = new Map();
const rate = new Map();

function shuffle(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
function newDeck(){ const d=[]; for(let r=1;r<=13;r++) for(let s=0;s<4;s++) d.push({rank:r,suit:s}); return shuffle(d); }
function sortHand(h){ h.sort((a,b)=>a.rank-b.rank||a.suit-b.suit); }
function log(room,msg){ room.log.push(msg); if(room.log.length>30) room.log.shift(); }
function makeCode(){ let c; do{ c=Array.from({length:5},()=>'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.floor(Math.random()*31)]).join(''); }while(rooms.has(c)); return c; }

function createRoom(nickname){
  const room = { code:makeCode(), phase:'lobby', players:[], hostId:null, round:0,
    turnIdx:0, requiredRank:1, pile:[], lastPlay:null, lastReveal:null,
    pendingWinnerId:null, roundWinnerId:null, turns:0, log:[], createdAt:Date.now(), lastActive:Date.now(), aiTimer:null };
  const p = addPlayer(room, nickname, false);
  room.hostId = p.id;
  rooms.set(room.code, room);
  return {room, player:p};
}
function addPlayer(room, nickname, isAI){
  const p = { id:crypto.randomUUID(), token:crypto.randomUUID(),
    name:(nickname||'玩家').toString().slice(0,12) || '玩家', isAI:!!isAI, hand:[], score:0 };
  room.players.push(p); return p;
}
const AI_NAMES = ['AI 阿牛','AI 小謊','AI 老千','AI 吹吹','AI 面不改色'];
function addAI(room){
  const used = new Set(room.players.map(p=>p.name));
  const name = AI_NAMES.find(n=>!used.has(n)) || ('AI '+(room.players.length+1));
  return addPlayer(room, name, true);
}

function startRound(room){
  room.round++;
  room.phase='playing'; room.pile=[]; room.lastPlay=null; room.lastReveal=null;
  room.pendingWinnerId=null; room.roundWinnerId=null; room.turns=0; room.requiredRank=1;
  room.players.forEach(p=>p.hand=[]);
  const deck = newDeck();
  deck.forEach((c,i)=>room.players[i%room.players.length].hand.push(c));
  room.players.forEach(p=>sortHand(p.hand));
  room.turnIdx = (room.round-1) % room.players.length;
  log(room, `第 ${room.round} 局開始！由 ${room.players[room.turnIdx].name} 先聲稱 A。`);
  scheduleAI(room);
}
function startMatch(room){
  while(room.players.length < MIN_PLAYERS) addAI(room);
  room.players.forEach(p=>p.score=0);
  room.round=0;
  log(room,'比賽開始，共 '+ROUNDS+' 局！');
  startRound(room);
}
function endRound(room, winner){
  room.phase = room.round>=ROUNDS ? 'matchEnd' : 'roundEnd';
  room.roundWinnerId = winner.id; room.pendingWinnerId=null;
  const oppCards = room.players.filter(p=>p.id!==winner.id).reduce((s,p)=>s+p.hand.length,0);
  const pts = Math.min(20, oppCards);
  winner.score += pts;
  log(room, `🏆 ${winner.name} 贏得第 ${room.round} 局，+${pts} 分！`);
  if(room.phase==='matchEnd'){
    const rank=[...room.players].sort((a,b)=>b.score-a.score);
    log(room, `比賽結束，冠軍是 ${rank[0].name}（${rank[0].score} 分）！`);
  }
}

class GameError extends Error {}
function current(room){ return room.players[room.turnIdx]; }

function doPlay(room, player, cardIndexes){
  if(room.phase!=='playing') throw new GameError('遊戲尚未開始');
  if(current(room).id!==player.id) throw new GameError('還沒輪到你');
  if(!Array.isArray(cardIndexes)||cardIndexes.length<1||cardIndexes.length>4) throw new GameError('要出 1–4 張牌');
  const idx=[...new Set(cardIndexes)];
  if(idx.length!==cardIndexes.length) throw new GameError('牌重複選取');
  for(const i of idx) if(!Number.isInteger(i)||i<0||i>=player.hand.length) throw new GameError('選的牌不在手牌中');
  // If previous player emptied hand and current player plays instead of challenging, previous wins.
  if(room.pendingWinnerId){
    const winner = room.players.find(p=>p.id===room.pendingWinnerId);
    log(room, `${player.name} 沒有抓吹牛，${winner.name} 出完手牌獲勝！`);
    endRound(room, winner); return;
  }
  const cards = idx.sort((a,b)=>b-a).map(i=>player.hand.splice(i,1)[0]);
  const claimed = room.requiredRank;
  room.pile.push(...cards);
  room.lastPlay = { playerId:player.id, playerName:player.name, claimedRank:claimed, count:cards.length, cards };
  room.lastReveal = null;
  log(room, `${player.name} 蓋下 ${cards.length} 張，聲稱是 ${rankLabel(claimed)}。`);
  room.turns++;
  if(player.hand.length===0) room.pendingWinnerId = player.id;
  room.requiredRank = nextRank(claimed);
  room.turnIdx = (room.turnIdx+1)%room.players.length;
  if(room.turns>=MAX_TURNS){
    const winner=[...room.players].sort((a,b)=>a.hand.length-b.hand.length)[0];
    log(room,'回合上限到，剩牌最少者獲勝。'); endRound(room,winner); return;
  }
  scheduleAI(room);
}

function doChallenge(room, player){
  if(room.phase!=='playing') throw new GameError('遊戲尚未開始');
  if(current(room).id!==player.id) throw new GameError('還沒輪到你');
  if(!room.lastPlay) throw new GameError('現在沒有可抓的出牌');
  const lp = room.lastPlay;
  if(lp.playerId===player.id) throw new GameError('不能抓自己');
  const challenged = room.players.find(p=>p.id===lp.playerId);
  const honest = lp.cards.every(c=>c.rank===lp.claimedRank);
  const pileCount = room.pile.length;
  room.lastReveal = { cards:lp.cards, claimedRank:lp.claimedRank, honest,
    challengerName:player.name, challengedName:challenged.name, pileCount, at:Date.now() };
  log(room, `${player.name} 抓吹牛！翻開 ${challenged.name} 的牌：${lp.cards.map(c=>rankLabel(c.rank)).join(' ')}（聲稱 ${rankLabel(lp.claimedRank)}）`);
  room.turns++;
  if(honest){
    player.hand.push(...room.pile); sortHand(player.hand);
    log(room, `是真的！${player.name} 把中央 ${pileCount} 張牌全部收走。`);
    room.pile=[]; room.lastPlay=null;
    if(room.pendingWinnerId===challenged.id){ endRound(room, challenged); return; }
    room.requiredRank = nextRank(lp.claimedRank);
    room.turnIdx = room.players.indexOf(challenged);
  } else {
    challenged.hand.push(...room.pile); sortHand(challenged.hand);
    log(room, `抓到了！${challenged.name} 吹牛，把中央 ${pileCount} 張牌全部收走。`);
    room.pile=[]; room.lastPlay=null; room.pendingWinnerId=null;
    room.requiredRank = nextRank(lp.claimedRank);
    room.turnIdx = room.players.indexOf(player);
  }
  if(room.turns>=MAX_TURNS){
    const winner=[...room.players].sort((a,b)=>a.hand.length-b.hand.length)[0];
    log(room,'回合上限到，剩牌最少者獲勝。'); endRound(room,winner); return;
  }
  scheduleAI(room);
}

// ---------- AI ----------
function aiDecide(room, me){
  const lp = room.lastPlay;
  if(lp && lp.playerId!==me.id){
    const mine = me.hand.filter(c=>c.rank===lp.claimedRank).length;
    let p = 0;
    if(mine + lp.count > 4) p = 1;                       // mathematically certain lie
    else {
      p = 0.10 + (lp.count-1)*0.13 + mine*0.16;
      if(room.pile.length>15) p += 0.15;
      if(room.pendingWinnerId) p = Math.max(p, 0.75);   // final-card play: usually challenge
    }
    if(Math.random() < Math.min(p,0.95)) return {type:'challenge'};
  }
  const req = room.requiredRank;
  const honestIdx = me.hand.map((c,i)=>c.rank===req?i:-1).filter(i=>i>=0);
  if(honestIdx.length) return {type:'play', cardIndexes:honestIdx.slice(0,4)};
  // Bluff: shed singleton ranks first.
  const counts={}; me.hand.forEach(c=>counts[c.rank]=(counts[c.rank]||0)+1);
  const order = me.hand.map((c,i)=>({i,n:counts[c.rank]})).sort((a,b)=>a.n-b.n);
  let n = 1;
  if(me.hand.length>12 && Math.random()<0.35) n=2;
  if(me.hand.length<=2) n=me.hand.length; // go for the win
  return {type:'play', cardIndexes:order.slice(0,Math.min(n,me.hand.length)).map(o=>o.i)};
}
function scheduleAI(room){
  if(room.aiTimer) return;
  const step=()=>{
    room.aiTimer=null;
    if(room.phase!=='playing') return;
    const cur=current(room);
    if(!cur || !cur.isAI) return;
    try{
      const d=aiDecide(room,cur);
      if(d.type==='challenge') doChallenge(room,cur); else doPlay(room,cur,d.cardIndexes);
    }catch(e){ /* AI must stay legal; ignore */ }
    if(room.phase==='playing' && current(room) && current(room).isAI){
      room.aiTimer=setTimeout(step, AI_DELAY+Math.random()*AI_DELAY*0.5);
    }
  };
  if(room.phase==='playing' && current(room) && current(room).isAI)
    room.aiTimer=setTimeout(step, AI_DELAY+Math.random()*AI_DELAY*0.5);
}

// ---------- HTTP ----------
function publicState(room, me){
  return {
    code:room.code, phase:room.phase, round:room.round, roundsTotal:ROUNDS,
    hostId:room.hostId, myId:me?me.id:null,
    players:room.players.map((p,i)=>({ id:p.id, name:p.name, isAI:p.isAI,
      handCount:p.hand.length, score:p.score, isTurn:room.phase==='playing'&&i===room.turnIdx,
      isHost:p.id===room.hostId })),
    myHand: me?me.hand:[],
    requiredRank:room.requiredRank, requiredRankLabel:rankLabel(room.requiredRank),
    pileCount:room.pile.length,
    lastPlay: room.lastPlay?{ playerName:room.lastPlay.playerName, claimedRank:room.lastPlay.claimedRank,
      claimedRankLabel:rankLabel(room.lastPlay.claimedRank), count:room.lastPlay.count }:null,
    lastReveal: room.lastReveal?{ cards:room.lastReveal.cards, claimedRankLabel:rankLabel(room.lastReveal.claimedRank),
      honest:room.lastReveal.honest, challengerName:room.lastReveal.challengerName,
      challengedName:room.lastReveal.challengedName, pileCount:room.lastReveal.pileCount }:null,
    pendingWinnerName: room.pendingWinnerId?(room.players.find(p=>p.id===room.pendingWinnerId)||{}).name:null,
    roundWinnerName: room.roundWinnerId?(room.players.find(p=>p.id===room.roundWinnerId)||{}).name:null,
    log:room.log.slice(-20),
  };
}
function send(res, code, obj){
  const body=JSON.stringify(obj);
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}); res.end(body);
}
function readBody(req){
  return new Promise((resolve,reject)=>{
    let s=''; req.on('data',d=>{ s+=d; if(s.length>16384){ reject(new GameError('請求太大')); req.destroy(); }});
    req.on('end',()=>{ try{ resolve(s?JSON.parse(s):{}); }catch(e){ reject(new GameError('格式錯誤')); }});
    req.on('error',reject);
  });
}
function createHandler(){
  const clientHtml = fs.readFileSync(path.join(__dirname,'client.html'),'utf8');
  return async (req,res)=>{
    try{
      const ip=req.socket.remoteAddress||'?';
      const now=Date.now();
      const hits=(rate.get(ip)||[]).filter(t=>now-t<60000); hits.push(now); rate.set(ip,hits);
      if(hits.length>900) return send(res,429,{error:'太頻繁了，稍等一下'});
      const url=new URL(req.url,'http://x');
      const parts=url.pathname.split('/').filter(Boolean);
      if(req.method==='GET' && parts.length===0){
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); return res.end(clientHtml);
      }
      if(parts[0]!=='api'||parts[1]!=='rooms') return send(res,404,{error:'找不到'});
      if(req.method==='POST' && parts.length===2){
        const b=await readBody(req);
        const {room,player}=createRoom(b.nickname);
        return send(res,200,{roomCode:room.code,playerId:player.id,token:player.token});
      }
      const room=rooms.get((parts[2]||'').toUpperCase());
      if(!room) return send(res,404,{error:'房間不存在'});
      room.lastActive=now;
      const action=parts[3];
      if(req.method==='GET' && action==='state'){
        const me=room.players.find(p=>p.token===url.searchParams.get('token'));
        return send(res,200,publicState(room,me));
      }
      if(req.method!=='POST') return send(res,405,{error:'方法不支援'});
      const b=await readBody(req);
      if(action==='join'){
        if(room.phase!=='lobby') throw new GameError('遊戲已經開始');
        if(room.players.length>=MAX_PLAYERS) throw new GameError('房間滿了（最多 6 人）');
        const p=addPlayer(room,b.nickname,false);
        log(room,p.name+' 加入房間。');
        return send(res,200,{roomCode:room.code,playerId:p.id,token:p.token});
      }
      const me=room.players.find(p=>p.token===b.token);
      if(!me) return send(res,403,{error:'身分驗證失敗'});
      const hostOnly=()=>{ if(me.id!==room.hostId) throw new GameError('只有房主可以操作'); };
      switch(action){
        case 'ai': hostOnly();
          if(room.phase!=='lobby') throw new GameError('遊戲已經開始');
          if(room.players.length>=MAX_PLAYERS) throw new GameError('房間滿了（最多 6 人）');
          log(room,addAI(room).name+' 加入房間。'); break;
        case 'start': hostOnly();
          if(room.phase!=='lobby') throw new GameError('遊戲已經開始');
          startMatch(room); break;
        case 'play': doPlay(room,me,b.cardIndexes); break;
        case 'challenge': doChallenge(room,me); break;
        case 'next-round': hostOnly();
          if(room.phase!=='roundEnd') throw new GameError('現在不能開始下一局');
          startRound(room); break;
        case 'rematch': hostOnly();
          if(room.phase!=='matchEnd'&&room.phase!=='roundEnd') throw new GameError('比賽還沒結束');
          room.phase='lobby'; room.round=0; room.players.forEach(p=>{p.score=0;p.hand=[];});
          room.pile=[];room.lastPlay=null;room.lastReveal=null;room.pendingWinnerId=null;room.roundWinnerId=null;
          log(room,'回到大廳，準備再來一場！'); break;
        default: return send(res,404,{error:'找不到操作'});
      }
      return send(res,200,publicState(room,me));
    }catch(e){
      return send(res, e instanceof GameError?400:500, {error:e.message||'伺服器錯誤'});
    }
  };
}

setInterval(()=>{ const now=Date.now();
  for(const [code,room] of rooms) if(now-room.lastActive>2*3600*1000){ if(room.aiTimer)clearTimeout(room.aiTimer); rooms.delete(code); }
}, 10*60*1000).unref();

if(require.main===module){
  const port=process.env.PORT||8802;
  const host=(process.env.HOST||process.env.RENDER)?'0.0.0.0':'127.0.0.1';
  http.createServer(createHandler()).listen(port,host,()=>console.log('吹牛 listening on '+host+':'+port));
}
module.exports={ createHandler, _internals:{ rooms, createRoom, addPlayer, addAI, startMatch, startRound, doPlay, doChallenge, rankLabel, nextRank } };
