# 卡坦島線上對戰（歡樂線上桌遊吧）

2–4 人連線卡坦島（真人 + AI 補位），Node.js 零依賴。畫面採美式漫畫風，並依需求「大清楚」：棋盤、數字標記、資源圖示、字體與按鈕全部放大，手機上也清楚易讀。

## 執行

```bash
node server.js        # PORT 預設 8790，HOST/RENDER 時綁 0.0.0.0
node test.js          # 單元 + API 完整對局測試（AI_DELAY_MS=0 加速）
```

伺服器匯出 `createHandler()`（`req.url` 預先去除掛載前綴），client 使用相對路徑 fetch，可掛在子路徑下。

## 規則實作

- 19 格六角島（3-4-5-4-3）：森林×4、牧場×4、麥田×4、丘陵×3、山脈×3、沙漠×1；數字標記標準組（2,3,3,4,4,5,5,6,6,8,8,9,9,10,10,11,11,12），隨機擺放且 6/8 不相鄰；強盜起始在沙漠。9 個港口（3:1 通用×4、指定資源 2:1×5）位於海岸邊，兩端頂點皆可使用。
- 設置：蛇形順序各放村莊＋道路兩輪，第二個村莊領取相鄰土地起始資源；距離規則（村莊不可相鄰）。
- 回合：擲 2 顆骰生產（村莊 1、城市 2，強盜格不生產）；擲 7 時手牌 >7 者棄一半，擲者移動強盜並隨機偷相鄰對手 1 張。
- 建造：道路（木+磚）、村莊（木+磚+羊+麥）、城市（麥×2+礦×3）、發展卡（羊+麥+礦）；配件上限道路 15／村莊 5／城市 4。
- 發展卡 25 張：騎士×14、勝利點×5、道路建設×2、豐收之年×2、壟斷×2；每回合限打 1 張，剛買的下回合才能打（騎士可在擲骰前打）。
- 交易：銀行 4:1（港口 3:1／2:1）；玩家提議交易，其他人接受/拒絕，提議者選一位接受者成交，回合結束提議失效。
- 計分：村莊 1、城市 2、勝利點卡 1（隱藏）、最長道路（≥5 且唯一最長）2、最大軍隊（≥3 騎士且唯一最多）2；自己回合達到 10 分獲勝。最長道路以圖論最長路徑計算，對手建築會截斷。
- AI：設置依產量機率＋資源多樣性＋港口估分；建造優先城市＞村莊＞發展卡＞道路；銀行交易補齊建造；接受有利的玩家交易；強盜針對領先者；不主動發起玩家交易（簡化）。

## API

- `POST /api/rooms {nickname}` → `{roomCode, playerId, token}`
- `POST /api/rooms/:code/join|ai|start|rematch`
- `GET /api/rooms/:code/state?token=`（個人化狀態：自己的資源/發展卡、合法放置提示、交易提議）
- `POST /api/rooms/:code/action {token, type, ...}`，type 包含
  `placeSettlement / placeRoad / roll / discard / moveRobber / steal /
   buildRoad / buildSettlement / buildCity / buyDev / playDev /
   bankTrade / offerTrade / acceptTrade / declineTrade / executeTrade / cancelTrade / endTurn`

房間存於記憶體（重啟即消失），閒置 2 小時清除；暱稱 12 字、body 16KB、per-IP 900 次/分鐘。
