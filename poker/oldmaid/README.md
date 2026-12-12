# 抽鬼牌線上對戰（Old Maid）

歡樂線上桌遊吧「撲克遊戲」類別遊戲。Node.js、零 npm 依賴，美式漫畫風格介面。

## 啟動

```bash
node server.js        # PORT 預設 8806；HOST 或 RENDER 存在時綁 0.0.0.0，否則 127.0.0.1
node test.js          # 單元測試 + API 完整比賽（1 真人 + 3 AI，3 局）
```

## 模組合約

`server.js` 匯出 `module.exports = { createHandler }`（另含測試用內部函式）。
handler 處理（路徑前綴已由掛載端剝除）：

- `GET /` → `client.html`
- `GET /api/health`
- `POST /api/rooms` `{nickname}` → `{roomCode, playerId, token}`
- `POST /api/rooms/:code/join` `{nickname}` → `{playerId, token}`
- `POST /api/rooms/:code/ai` `{token}`（房主，大廳）
- `POST /api/rooms/:code/start` `{token}`（房主，至少 2 人）
- `GET  /api/rooms/:code/state?token=` → 個人化狀態（只有自己的手牌可見）
- `POST /api/rooms/:code/draw` `{token, index}`（別名 `play`）— 從順時針下一位有牌玩家手牌抽第 `index` 張
- `POST /api/rooms/:code/next-round` `{token}`（房主）
- `POST /api/rooms/:code/rematch` `{token}`（房主，回大廳）

client 使用相對路徑 fetch（`api/rooms`），可掛在任意前綴下。輪詢間隔 1.5 秒。

## 規則

- 2–4 人（真人 + AI 補位），53 張牌（52 + 1 鬼牌）全部發完，盡量平均。
- 同點數兩張（花色不限）湊成對子，開局與每次抽牌後伺服器自動丟掉；鬼牌永不配對。
- 輪流從順時針下一位還有牌的玩家手中點選位置抽 1 張。對方手牌順序在伺服器端打亂且不公開，位置有意義但內容未知；`lastDraw` 事件不洩漏抽到的牌。
- 手牌清空者依序安全下莊；最後只剩一人拿著鬼牌，該玩家輸掉該局。
- 共 3 局。計分：第 k 名下莊得（人數 − k）分，輸家 0 分（4 人：+3/+2/+1/0；3 人：+2/+1/0；2 人：+1/0）。起始抽牌者逐局輪替。
- AI 隨機選位置抽牌（會避開上次抽到鬼牌的位置），延遲約 0.7 秒行動。
- 房間存於記憶體，閒置 2 小時清除；暱稱上限 12 字、請求內容上限 16KB、每 IP 900 次/分鐘。

## 檔案

- `server.js` — 伺服器與遊戲邏輯
- `client.html` — zh-TW 單頁客戶端（美式漫畫風：粗墨線、半色調網點、硬陰影、星爆徽章、鬼牌小丑牌面）
- `test.js` — 測試（牌數守恆、對子移除、鬼牌輸家、非法抽牌拒絕、3 局完整比賽）
