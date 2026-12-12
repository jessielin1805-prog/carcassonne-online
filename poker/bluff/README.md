# 吹牛線上對戰（Bluff / 唬爛 / 大話牌）

歡樂線上桌遊吧「撲克遊戲」類別。Node.js、零 npm 依賴、美式漫畫風格介面＋大張乾淨牌面（只顯示數字與花色）。

## 執行
- 直接啟動：`node server.js`（PORT 預設 8802；HOST 或 RENDER 環境變數存在時綁 0.0.0.0，否則 127.0.0.1）
- 掛載到合併伺服器：`const {createHandler}=require('./server.js')`，handler 服務 `GET /`（client.html）與 `/api/...`；掛載時傳入的 `req.url` 需已去除路徑前綴。client.html 使用相對路徑（`api/rooms`）。
- 測試：`node test.js`（AI 延遲可用 `AI_DELAY_MS` 環境變數調整，預設 900ms）

## 規則（使用者指定版本）
- 2–6 人（真人 + AI 補位；房主可加 AI，開始時不足 2 人自動補 AI 到 2 人）。一副 52 張牌（不含鬼牌）全發完，每人手牌可能差 1 張。
- 第一局由持有 ♦3 的人先領出；之後每局領出者輪替（下一位玩家）。
- 領出者拿 1–3 張牌蓋在中央，並報出點數與張數（例如「兩張 7」），點數自己指定，出的牌可以真、可以假（吹牛）。
- 跟牌者三選一：跟牌（蓋 1–3 張，聲稱同一個點數）、PASS（不跟；之後有人出牌還能再跟，連續 PASS 計數在有人出牌時歸零）、或喊「抓！」翻開上一家剛出的牌。線上版由輪到的玩家喊抓。
- 抓包：真的在說謊 → 出牌者把中央所有牌收進手牌，由抓的人重新指定新點數領出；沒有說謊 → 喊抓的人收走中央所有牌，由被抓的人重新領出。
- 全員 PASS（除最後出牌者外所有人都 PASS）：中央的牌移到旁邊棄牌堆（不再使用），由最後出牌的人重新指定新點數領出。
- 最先把手牌出完的人獲勝，但最後一手可以被抓：被抓到說謊要把中央牌全收回來繼續打；被抓但誠實、下一位跟牌、或全員 PASS，出完的人直接贏得該局。
- 計分：每局贏家得「其他玩家剩餘手牌總數」分，上限 20。共 3 局，累計總分排名，房主可再來一場。
- 安全上限：單局 600 次行動，屆時剩牌最少者勝。

## AI
- 領出：聲稱自己持有最多的點數，多半誠實出牌，偶爾吹牛；剩 ≤3 張時全出拚勝。
- 跟牌：有該點數就誠實跟；沒有時依中央牌堆大小、該點數已被聲稱的總張數與手牌數決定吹牛或 PASS。
- 抓包：機率依聲稱張數、自己持有該點數的張數、該點數累計聲稱是否超過 4 張、中央牌堆大小計算；若自己持有 + 上一手聲稱 > 4（數學上必假）必抓；對方出完手牌時 85% 抓（只有抓能阻止對方獲勝）。

## API
- `POST api/rooms` {nickname} → {roomCode, playerId, token}
- `POST api/rooms/:code/join` {nickname}
- `POST api/rooms/:code/ai` {token}（房主，大廳）
- `POST api/rooms/:code/start` {token}（房主）
- `GET api/rooms/:code/state?token=`（個人化狀態：自己的手牌、目前聲稱點數 claimedRank（領出階段為 null）、中央牌數、棄牌堆張數、連續 PASS 數、各玩家 PASS 標示、上一手聲稱、翻牌結果、待定贏家、計分、戰況紀錄）
- `POST api/rooms/:code/play` {token, cardIndexes:[1–3 個], claimedRank:領出時必填 1–13，跟牌時須等於目前點數}
- `POST api/rooms/:code/pass` {token}
- `POST api/rooms/:code/challenge` {token}
- `POST api/rooms/:code/next-round` {token}（房主）
- `POST api/rooms/:code/rematch` {token}（房主，回到大廳）

房間存於記憶體（重啟即消失），閒置 2 小時清除；暱稱上限 12 字、body 上限 16KB、per-IP 900 次/分鐘。
