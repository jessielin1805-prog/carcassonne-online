# 撿紅點線上對戰 (Pick Red)

歡樂線上桌遊吧「撲克遊戲」分類。Node.js 零依賴，`node server.js` 直接啟動（PORT 預設 8803；HOST/RENDER 存在時綁 0.0.0.0）。

## 模組合約

- `server.js` 匯出 `module.exports = { createHandler }`；handler 服務 `GET /` → client.html、API `/api/...`（url 已去除掛載前綴），可掛載於合併伺服器的路徑前綴下。
- `client.html` 使用相對路徑 fetch（`api/rooms`），1.5 秒輪詢個人化狀態。

## 規則

- 2–4 人（真人 + AI 補位，房主加 AI，最少 2 人）。
- 發牌：桌面 4 張、牌堆 24 張；手牌 2 人各 12、3 人各 8、4 人各 6（回合總數恰等於牌堆張數，翻牌剛好翻完）。
- 配對：A–9 兩張相加 = 10（A+9、2+8、3+7、4+6、5+5）；10/J/Q/K 只能配相同點數。
- 回合：(1) 打出一張手牌，能配桌面牌就一起撿走（多張可配自己選），不能配留在桌面；
  (2) 翻牌堆頂一張，能配就撿走（多張可配自己選，含剛打出的牌），不能配放到桌面。牌堆空則跳過翻牌。
- 手牌與牌堆耗盡該局結束，桌面剩牌不計分。共 3 局累計總分，最高者勝，同分並列；每局先手輪替。
- 計分（只算紅牌 ♥♦）：紅 A = 20；紅 2–9 = 牌面；紅 10/J/Q/K = 10；黑牌 0。全副紅牌共 208 分。

## API

- `POST /api/rooms` {nickname} → {roomCode, playerId, token}
- `POST /api/rooms/:code/join` / `ai`（房主）/ `start`（房主）
- `GET /api/rooms/:code/state?token=` 個人化狀態（自己的手牌/已撿牌、桌面、牌堆數、階段、pendingFlip 與合法目標、比分、事件紀錄）
- `POST /api/rooms/:code/play` {token, cardId, targetId?}（有可配目標時必須指定 targetId）
- `POST /api/rooms/:code/flip` {token, targetId}（翻牌多目標時選擇）
- `POST /api/rooms/:code/next-round`（房主）/ `rematch`（房主）

伺服器全驗證（回合、持有牌、配對合法性、階段）；暱稱上限 12 字、body 上限 16KB、per-IP 900/分鐘、房間閒置 2 小時清除、記憶體房間（重啟進行中對局中斷）。

## AI

貪婪最大化撿分（撿走紅 A/紅人頭額外加權），沒得撿時優先丟黑牌/低分牌避免把紅分牌留在桌面送人；翻牌選擇撿分最高者。永遠合法出牌，約 0.75 秒一步。

## 畫風

美式漫畫風：粗黑墨線、半色調網點、硬式陰影、紅黃藍高飽和、奶油紙面板、漫畫刊頭、星爆計分徽章；紅分牌右上角金色星爆標分數，可配桌面牌黃色脈動高亮。

## 測試

`node test.js`：配對/計分單元測試（總分 208）、API 完整三局（1 真人隨機合法 + 2 AI）、牌張守恆、單局分數 ≤208、非法配對拒絕、client JS 語法檢查。
