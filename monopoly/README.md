# 地產大亨線上對戰（monopoly-online）

歡樂線上桌遊吧的地產交易遊戲：2–4 人連線對戰、AI 補位、美系漫畫風大棋盤。
棋盤地名、機會／命運牌文字皆為台灣主題原創內容，採標準地產交易遊戲結構。

## 啟動

```bash
node server.js        # 預設 http://127.0.0.1:8796
PORT=3000 node server.js
node test.js          # 跑測試（無外部相依，Node >= 18）
```

- `PORT` 環境變數指定埠號（預設 8796）。
- `HOST` 環境變數或 `RENDER` 環境存在時綁定 `0.0.0.0`，否則 `127.0.0.1`。
- 零外部相依，只用 Node 內建模組（http/fs/path/crypto）。
- 匯出 `createHandler()` 可掛載到其他伺服器的子路徑（client 使用相對路徑 fetch）。

## 玩法

1. 房主建立房間取得 5 碼代碼，朋友用代碼加入；房主可加入 AI 補位（總共 2–4 人）後開始。
2. 起始資金 $1500，經過或停在起點領 $200。擲雙骰可再擲，連續三次雙骰入獄。
3. 停在無主地產可買下；停在別人的地產付租金。集滿同色地產空地租金加倍，並可平均蓋房（4 棟後升級旅館），賣建築回收半價。
4. 車站（台北／台中／台南／高雄）租金依擁有數 $25／50／100／200；電力／自來水公司租金為骰點 ×4（兩間 ×10）。
5. 機會、命運各 16 張：移動、獎金、罰款、維修費、免獄卡、入獄、向大家收／付錢等。
6. 入獄後可繳 $50 保釋金、用免獄卡或試擲雙骰（失敗 3 次須繳錢並依點數前進）；獄中仍可收租、蓋房、交易。
7. 抵押地產取得半價現金，贖回付抵押值＋10% 利息；抵押中不收租、擋住同色蓋房。
8. 自己回合可提出交易（現金＋地產交換，對方接受才成立）。
9. 付不出錢進入債務階段：賣建築／抵押籌錢後繳清，籌不出來破產，資產全給債權人（欠銀行則地產歸還銀行）。
10. 最後一位未破產者獲勝；滿 60 回合以淨資產（現金＋地產價值＋建築成本）最高者獲勝。重開保留玩家與累計勝場。

## 簡化規則（與經典規則的差異）

- 不買的地產不拍賣，直接保留無主。
- 房屋／旅館供應量無上限。
- 免獄卡不可交易（破產時會轉給債權人）。
- 同一時間只允許一筆交易提案，交易未決時提案者不能擲骰／結束回合。
- 60 回合上限以淨資產決勝，避免無限對局。

## API

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/`、`/index.html` | 遊戲頁面 |
| GET | `/api/health` | 健康檢查 |
| POST | `/api/rooms` | 建立房間 `{nickname}` |
| POST | `/api/rooms/:code/join` | 加入房間 `{nickname}` |
| POST | `/api/rooms/:code/ai` | 房主加入 AI `{token}` |
| POST | `/api/rooms/:code/start` | 房主開始遊戲 |
| POST | `/api/rooms/:code/rematch` | 房主重開（回大廳，保留勝場） |
| GET | `/api/rooms/:code/state?token=` | 個人化遊戲狀態（client 每 1.5 秒輪詢） |
| POST | `/api/rooms/:code/roll` | 擲骰 |
| POST | `/api/rooms/:code/buy`、`/decline` | 買下／不買停留地產 |
| POST | `/api/rooms/:code/end-turn` | 結束回合 |
| POST | `/api/rooms/:code/pay-jail`、`/use-jail-card`、`/roll-jail` | 出獄三選一 |
| POST | `/api/rooms/:code/build`、`/sell-building` | 蓋房／賣建築 `{spaceIdx}` |
| POST | `/api/rooms/:code/mortgage`、`/unmortgage` | 抵押／贖回 `{spaceIdx}` |
| POST | `/api/rooms/:code/trade` | 提出交易 `{targetIdx, offerCash, requestCash, offerProps, requestProps}` |
| POST | `/api/rooms/:code/trade-respond`、`/trade-cancel` | 回覆／取消交易 |
| POST | `/api/rooms/:code/pay-debt`、`/bankrupt` | 繳清債務／宣告破產 |

所有動作皆由伺服器依回合、階段與擁有權驗證。房間存於記憶體，閒置 2 小時清除，有房間數與請求頻率上限。

## 檔案

- `server.js` — 伺服器、遊戲邏輯、AI（匯出 `createHandler`、`BOARD`、`calcRent` 等供測試）
- `client.html` — 美系漫畫風大棋盤客戶端（手機滿版、點格看詳情）
- `test.js` — 完整測試：棋盤組成、租金、移動、雙骰、監獄、牌效、蓋房、抵押、交易、債務、破產、回合上限、整局 AI 對戰
- `package.json` — `npm start` / `npm test`
