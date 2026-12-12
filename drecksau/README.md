# 髒小豬 Drecksau（線上版）

歡樂線上桌遊吧的《髒小豬》(Drecksau / Dirty Pig) 基本版連線桌遊。Node.js 零依賴，
美式漫畫風大字可愛介面：乾淨小豬粉紅難過臉、髒小豬泥巴開心臉，豬舍／鎖／避雷針大徽章。

## 執行

```bash
node server.js        # 預設 http://127.0.0.1:8792
PORT=9000 node server.js
node test.js          # 規則單元測試 + API 完整比賽測試
```

`HOST` 環境變數或 `RENDER` 環境存在時綁定 `0.0.0.0`。房間存於記憶體（上限 200 間，
2 小時無活動清除），有基本 rate limit。`server.js` 匯出 `createHandler()` 可掛到其他伺服器；
客戶端全部使用相對路徑 fetch（`api/rooms/...`），可部署在子路徑下。

## 玩法（基本版，66 張：12 小豬牌 + 54 行動牌）

- 2–4 人（真人 + AI 補位）。小豬數：2 人 5 隻、3 人 4 隻、4 人 3 隻，全部乾淨面朝上。手牌 3 張。
- 回合：出 1 張牌或棄 1 張牌，然後抽 1 張。牌堆抽完把棄牌洗回。
- 三張手牌都不能出時，可亮牌全部棄掉、重抽 3 張（伺服器驗證），結束回合。
- 行動牌：泥巴澡 ×21、農夫洗小豬 ×8、下雨 ×4、豬舍 ×9、打雷 ×4、避雷針 ×4、鎖住豬舍 ×4。
  - 🟤 泥巴澡：自己一隻乾淨小豬變髒。
  - 🧑‍🌾 農夫洗小豬：別人一隻髒小豬洗乾淨（鎖住豬舍擋得住；只有豬舍擋不住）。
  - 🌧️ 下雨：所有沒豬舍的髒小豬（含自己的）沖乾淨。
  - 🏠 豬舍：蓋在自己一隻小豬上，防下雨。
  - ⚡ 打雷：劈壞別人一間豬舍（鎖一起掉；有避雷針劈不壞）。
  - 📡 避雷針：裝在自己有豬舍的小豬上，防打雷。
  - 🔒 鎖住豬舍：只能鎖自己髒髒又有豬舍的小豬，防農夫。豬舍＋鎖＋避雷針＝🍀幸運小豬。
- 自己小豬全部變髒立即贏得回合。共 3 回合：回合勝者 +5 分，其他人每隻髒小豬 +1 分，
  累計排名；房主可按「再來一場」回大廳重開。

## API

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/rooms` | 建立房間 `{nickname}` → `{roomCode, playerId, token}` |
| POST | `/api/rooms/:code/join` | 加入房間 `{nickname}` |
| POST | `/api/rooms/:code/ai` | 房主加入 AI `{token}` |
| POST | `/api/rooms/:code/start` | 房主開始比賽 |
| GET | `/api/rooms/:code/state?token=` | 個人化狀態（自己手牌、合法目標、`canRevealRedraw`） |
| POST | `/api/rooms/:code/play` | 出牌/棄牌 `{token, cardIndex, mode:'play'\|'discard', targetPlayerId, targetPigIndex}` |
| POST | `/api/rooms/:code/redraw` | 三張都不能出時亮牌換牌 |
| POST | `/api/rooms/:code/next-round` | 房主開始下一回合 |
| POST | `/api/rooms/:code/rematch` | 房主重開回大廳 |

客戶端每 1.5 秒輪詢狀態；token 存 localStorage，重新整理自動回同一房間。

## 檔案

- `server.js` — 遊戲邏輯、AI、HTTP API（匯出 `createHandler` 與規則函式供測試）
- `client.html` — 單檔客戶端（漫畫風、大豬卡 SVG、點牌→亮目標→點小豬）
- `test.js` — 牌組/設置、各牌合法性與效果、亮牌換牌、勝負計分、API 完整 3 回合比賽與牌守恆
