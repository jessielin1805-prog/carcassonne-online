# 吹牛線上對戰（Bluff / Cheat）

歡樂線上桌遊吧「撲克遊戲」類別。Node.js、零 npm 依賴、美式漫畫風格。

## 執行
- 直接啟動：`node server.js`（PORT 預設 8802；HOST 或 RENDER 環境變數存在時綁 0.0.0.0，否則 127.0.0.1）
- 掛載到合併伺服器：`const {createHandler}=require('./server.js')`，handler 服務 `GET /`（client.html）與 `/api/...`；掛載時傳入的 `req.url` 需已去除路徑前綴。client.html 使用相對路徑（`api/rooms`）。
- 測試：`node test.js`（AI 延遲可用 `AI_DELAY_MS` 環境變數調整，預設 900ms）

## 規則
- 3–6 人（真人 + AI 補位；房主可加 AI，開始時不足 3 人自動補滿）。52 張牌平均分完。
- 依 A、2、3…K、A… 順序輪流：蓋下 1–4 張牌，聲稱是本回合指定點數（可說謊），或改為「抓吹牛」挑戰上一位玩家。
- 抓吹牛：翻開上一位剛出的牌。任一張不是聲稱點數 → 說謊者收走中央全部牌，由挑戰者領出；全是真的 → 挑戰者收走中央全部牌，由被抓者領出。下一回合指定點數 = 被挑戰點數的下一個（不重置回 A）。
- 出完手牌者：下一位玩家可抓吹牛；若下一位改為出牌、或抓錯（牌是真的），出完者立即贏得該局；若被抓到說謊，收回中央牌繼續。
- 計分：每局贏家得「其他玩家剩餘手牌總數」分，上限 20。共 3 局，累計總分排名，房主可再來一場。
- 安全上限：單局 500 回合，屆時剩牌最少者勝。

## AI
- 有指定點數的牌就誠實打出（最多 4 張）；沒有就吹牛，優先丟單張點數的牌，手牌多時偶爾吹 2 張，剩 ≤2 張時全出拚勝。
- 抓吹牛機率依聲稱張數、自己持有該點數的張數、中央牌堆大小計算；若自己持有張數 + 聲稱張數 > 4（數學上必假）必抓；對方出完手牌時高機率（75%）抓。

## API
- `POST api/rooms` {nickname} → {roomCode, playerId, token}
- `POST api/rooms/:code/join` {nickname}
- `POST api/rooms/:code/ai` {token}（房主，大廳）
- `POST api/rooms/:code/start` {token}（房主）
- `GET api/rooms/:code/state?token=`（個人化狀態：自己的手牌、指定點數、中央牌數、上一手聲稱、翻牌結果、計分、戰況紀錄）
- `POST api/rooms/:code/play` {token, cardIndexes:[1–4 個]}
- `POST api/rooms/:code/challenge` {token}
- `POST api/rooms/:code/next-round` {token}（房主）
- `POST api/rooms/:code/rematch` {token}（房主，回到大廳）

房間存於記憶體（重啟即消失），閒置 2 小時清除；暱稱上限 12 字、body 上限 16KB、per-IP 900 次/分鐘。
