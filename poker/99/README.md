# 九九線上對戰（Ninety-Nine）

「歡樂線上桌遊吧」撲克遊戲類別之一。Node.js、零 npm 依賴、美式漫畫風格介面。

## 執行

```bash
node server.js        # PORT 預設 8805；HOST/RENDER 環境變數存在時綁 0.0.0.0，否則 127.0.0.1
node test.js          # 單元 + API 完整對局測試
```

## 模組合約（掛載於路徑前綴下）

- `server.js` 匯出 `module.exports = { createHandler }`。
- handler 處理 `GET /` → `client.html`，以及 `/api/...`（URL 已預先去除掛載前綴）。
- client 使用相對路徑 fetch（`api/rooms`），可掛在任意前綴下。

## 玩法（台灣常見版本）

- 2–4 人（真人 + AI 補位，房主加 AI，最少 2 人開始）。每人 5 張牌、3 枚籌碼（命），總數從 0 開始，順時針出牌。
- 牌效：A = +1 或 +11（自選）；2、3、6、7、8、9 = 加牌面；4 = 迴轉方向；5 = 指定一位其他存活玩家接著出；10 = +10 或 -10（自選）；J = 跳過下一位（2 人時等於再出一次）；Q = +20 或 -20（自選）；K = 總數直接變 99；鬼牌 ×2 = 總數歸零。牌組共 54 張。
- 減法（10/Q）使總數最低為 0，不會變負數。
- 出牌後抽回 5 張；牌堆抽完時棄牌洗回（總數不變）。
- 輪到你卻沒有任何牌能出（考慮所有選擇仍會超過 99）：損失 1 枚籌碼，總數歸零、方向回到順時針，由你（手牌保留）重新開始這一輪；籌碼歸零則出局。最後留有籌碼的人贏得整場。
- 有牌能出時必須出牌，不能自願爆掉。

## API

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/rooms` | `{nickname}` → `{roomCode, playerId, token}` |
| POST | `/api/rooms/:code/join` | 加入房間（大廳階段，最多 4 人） |
| POST | `/api/rooms/:code/ai` | 房主加 AI |
| POST | `/api/rooms/:code/start` | 房主開始（至少 2 人） |
| GET | `/api/rooms/:code/state?token=` | 個人化狀態（自己的手牌含每張合法選項、總數、方向、籌碼、上一張牌、紀錄） |
| POST | `/api/rooms/:code/action` | `{token, type:'play', cardIndex, choice, targetId}` 或 `{token, type:'loseLife'}` |
| POST | `/api/rooms/:code/rematch` | 房主再來一場 |

- `choice`：A 為 `1`/`11`，10 為 `10`/`-10`，Q 為 `20`/`-20`，其他牌為 `null`。
- `targetId`：打出 5 時必填，指定其他存活玩家。
- 爆掉流程：狀態 `mustLoseLife=true` 且輪到你時，client 顯示爆炸彈窗，玩家按確認送 `loseLife`（AI 自動處理）。
- 伺服器全驗證（回合、合法選項、指定目標）；手牌僅本人可見，他人只見張數。
- 房間存於記憶體，閒置 2 小時清除；body 上限 16KB；暱稱上限 12 字；per-IP 900 次/分鐘。

## AI

啟發式評分：偏好把總數推高（推到 99 額外加分）施壓下家；K 在總數低時保留、鬼牌留到總數 >90 的危急時刻；4/5/J 視為保命兼保留手牌；10/Q 減法為最後手段；5 指定籌碼最少（其次手牌最少）的對手。永遠合法出牌，爆掉時自動損失籌碼。

## 檔案

- `server.js` — 伺服器 + 規則引擎 + AI（匯出 `createHandler`，另匯出 `buildDeck`/`legalOptions`/`hasAnyLegal` 供測試）
- `client.html` — zh-TW 單頁客戶端，美式漫畫風（粗墨線、半調網點、硬陰影、星爆總數徽章、>90 紅色脈動）
- `test.js` — 單元測試（牌效/迴轉/跳過/指定/K/鬼牌/減法下限/爆掉/出局）+ API 完整對局（1 真人隨機合法 + 2 AI 打到分出勝負）
