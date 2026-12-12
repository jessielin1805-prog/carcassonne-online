# 大老二 Big Two 線上對戰

歡樂線上桌遊吧「撲克遊戲」類別的遊戲之一。Node.js、零 npm 依賴。

## 執行

```bash
node server.js          # PORT 環境變數可改埠（預設 8801）；HOST/RENDER 時綁 0.0.0.0
node test.js            # 單元 + API 完整五局測試
```

## 模組合約（掛載於路徑前綴）

`server.js` 匯出 `module.exports = { createHandler }`。`createHandler()` 回傳
async `(req, res)` handler，假設 `req.url` 已去除掛載前綴：

- `GET /` 或 `/index.html` → `client.html`
- API 在 `/api/...` 之下（相對於掛載點）

`client.html` 全部使用相對 fetch 路徑（例如 `fetch('api/rooms')`），
因此可掛在任何前綴下運作。

## API

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `api/rooms` | `{nickname}` → `{roomCode, playerId, token}` |
| POST | `api/rooms/:code/join` | 加入房間（大廳階段、未滿 4 人） |
| POST | `api/rooms/:code/ai` | 房主加一位 AI |
| POST | `api/rooms/:code/start` | 房主開始；不足 4 人自動 AI 補滿 |
| GET | `api/rooms/:code/state?token=` | 個人化狀態（只看得到自己的手牌） |
| POST | `api/rooms/:code/play` | `{token, cards:[id...]}` 出牌，或 `{token, pass:true}` 不要 |
| POST | `api/rooms/:code/next` | 房主開始下一局（局間結算後） |
| POST | `api/rooms/:code/rematch` | 房主再來一場（分數歸零） |

房間存於記憶體，閒置 2 小時清除；body 上限 16KB、暱稱 12 字、
每 IP 900 次/分鐘（輪詢 1.5 秒一次綽綽有餘）。AI 出牌間隔可用
`AI_DELAY_MS` 環境變數調整（預設 750ms）。

## 規則（台灣標準）

- 固定 4 人、每人 13 張。持有 **♦3** 者先出，第一手必須包含 ♦3。
- 點數大小：2 > A > K > Q > J > 10 > … > 3；花色 ♠ > ♥ > ♦ > ♣。
- 牌型：單張、對子、三條；五張牌型由小到大：
  順子 < 同花 < 葫蘆 < 鐵支（四條+1）< 同花順。
- 順子大小：3-4-5-6-7 最小，依序 4-5-6-7-8 … 10-J-Q-K-A，
  再來 J-Q-K-A-2 < A-2-3-4-5 < 2-3-4-5-6 最大。
  同花先比最大牌（逐張比）再比花色；葫蘆比三條點數；鐵支比四條點數；
  單張/對子/三條比點數再比最大花色。
- 跟牌須同張數且更大（五張可用更大的牌型壓），或喊「不要」；
  其他三家都不要時，最後出牌者自由領出。
- 計分：先出完者贏該局；輸家依剩餘張數扣分——9 張以內每張 1 分、
  10–12 張每張 2 分、13 張全未出每張 3 分；贏家獲得全部扣分（零和）。
- 一場 5 局，累計總分排名；可再來一場。

## AI

啟發式：領出時優先甩多張低牌、保留 2 與 A；跟牌出最低可贏牌型，
下家剩 1 張或桌面玩家快出完時積極攔截；早期不浪費鐵支/同花順壓小順子/同花。
候選牌型產生器與提示按鈕共用同一套邏輯（`generateCandidates`）。
