// 歡樂線上桌遊吧 - 撲克遊戲合併伺服器
// 六款撲克遊戲掛在同一服務下：/big2/ /bluff/ /pickred/ /sevens/ /99/ /oldmaid/
const http = require('http');

const GAMES = [
  { path: 'big2', name: '大老二', players: '4 人', desc: '單張、對子、順子、同花、葫蘆、鐵支、同花順，♦3 先出！' },
  { path: 'bluff', name: '吹牛', players: '3–6 人', desc: '蓋牌喊牌，可以說謊；抓到吹牛的人收走整堆牌！' },
  { path: 'pickred', name: '撿紅點', players: '2–4 人', desc: '湊 10 撿牌，紅牌計分，紅 A 值 20 分！' },
  { path: 'sevens', name: '排七', players: '2–4 人', desc: '♣7 開局，四花色往兩邊接龍，蓋牌要小心！' },
  { path: '99', name: '九九', players: '2–4 人', desc: '累加不能超過 99，迴轉、指定、跳過、歸零，3 條命！' },
  { path: 'oldmaid', name: '抽鬼牌', players: '2–4 人', desc: '湊對丟掉、抽下家一張，最後拿鬼牌的人輸！' },
];

const handlers = {};
for (const g of GAMES) {
  handlers[g.path] = require('./' + g.path + '/server.js').createHandler();
}
// 派對小遊戲大集合（80 款）掛在同一服務 /party/，屬網站「桌上遊戲」分類，不列入撲克首頁
handlers.party = require('./party/server.js').createHandler();

function landing(res) {
  const cards = GAMES.map((g, i) => `
    <a class="card" href="${g.path}/">
      <div class="no">NO.0${i + 1}</div>
      <h2>${g.name}</h2>
      <div class="badge">${g.players}・可加 AI</div>
      <p>${g.desc}</p>
      <span class="btn">開始玩 ▶</span>
    </a>`).join('');
  const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>撲克遊戲｜歡樂線上桌遊吧</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:"PingFang TC","Microsoft JhengHei",system-ui,sans-serif;
background:#17203a;background-image:radial-gradient(rgba(255,255,255,.14) 1.6px,transparent 1.7px);background-size:14px 14px;color:#14141c}
header{background:#d9261c;border-bottom:5px solid #14141c;padding:26px 16px 20px;text-align:center;
background-image:radial-gradient(rgba(0,0,0,.18) 1.6px,transparent 1.7px);background-size:12px 12px}
h1{margin:0;color:#ffd23f;font-size:clamp(30px,7vw,52px);letter-spacing:2px;transform:rotate(-1.5deg);
-webkit-text-stroke:2px #14141c;text-shadow:4px 4px 0 #14141c}
.sub{display:inline-block;margin-top:12px;background:#fff8e7;border:3px solid #14141c;border-radius:14px;
padding:6px 16px;font-weight:700;box-shadow:4px 4px 0 #14141c}
main{max-width:980px;margin:26px auto;padding:0 14px 40px;display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:20px}
.card{display:block;text-decoration:none;color:#14141c;background:#fff8e7;border:4px solid #14141c;border-radius:16px;
padding:18px;box-shadow:8px 8px 0 #14141c;position:relative;transition:transform .12s}
.card:hover{transform:translate(-2px,-2px) rotate(-.5deg)}
.no{position:absolute;top:-14px;left:14px;background:#ffd23f;border:3px solid #14141c;border-radius:999px;
padding:2px 12px;font-weight:900;box-shadow:3px 3px 0 #14141c}
h2{margin:8px 0 8px;font-size:30px}
.badge{display:inline-block;background:#1d6fd1;color:#fff;border:3px solid #14141c;border-radius:999px;
padding:2px 12px;font-weight:800;font-size:14px}
p{line-height:1.55;font-weight:600}
.btn{display:inline-block;background:#ffd23f;border:3px solid #14141c;border-radius:12px;padding:8px 20px;
font-weight:900;box-shadow:4px 4px 0 #14141c}
footer{text-align:center;color:#fff8e7;font-weight:700;padding:0 16px 34px}
</style></head><body>
<header><h1>撲克遊戲</h1><div class="sub">歡樂線上桌遊吧・六款經典撲克，連線開打！</div></header>
<main>${cards}</main>
<footer>建立房間後把房間代碼傳給朋友就能一起玩，人不夠可以加 AI 補位。</footer>
</body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const seg = url.pathname.split('/').filter(Boolean);
    if (seg.length === 0) return landing(res);
    const handler = handlers[seg[0]];
    if (!handler) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('找不到這個遊戲'); }
    if (seg.length === 1 && !url.pathname.endsWith('/')) {
      res.writeHead(302, { Location: '/' + seg[0] + '/' + url.search });
      return res.end();
    }
    req.url = '/' + seg.slice(1).join('/') + url.search;
    await handler(req, res);
  } catch (e) {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('伺服器錯誤');
  }
});

const PORT = process.env.PORT || 8800;
const HOST = (process.env.RENDER || process.env.HOST) ? '0.0.0.0' : '127.0.0.1';
server.listen(PORT, HOST, () => console.log('撲克遊戲伺服器 http://' + HOST + ':' + PORT));
