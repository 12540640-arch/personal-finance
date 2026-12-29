# Firebase 本機測試與安全規則驗收

## 測試前準備

1. 在 Firebase Console 確認 Google provider 已啟用，授權網域包含測試用 `localhost`／`127.0.0.1` 以及實際 GitHub Pages 網域。
2. 將專案根目錄的 `firestore.rules` 全文貼入 Firestore「規則」編輯器。先使用規則遊樂場（Rules Playground）測試草稿；未經確認不要部署網站或發布規則。
3. 本機網站可直接開啟 `index.html` 測本機資料。Google 登入及 Firestore 請使用授權網域下的 HTTP 網址，例如在已有 Python 的環境執行：

   ```powershell
   python -m http.server 8000 --bind 127.0.0.1
   ```

   然後瀏覽 `http://127.0.0.1:8000`。本機登入需要連線至 Firebase CDN 與 Firebase 專案。
4. 所有驗收資料使用虛構金額與測試用帳號，不要使用真實財務資料。

## Firestore Rules Playground 測試

在 Firebase Console 的 Firestore Rules Playground 以草稿規則測試以下案例。`uidA`、`uidB`、文件 ID 及內容均為示意值：

| 測試 | 模擬身分 | 操作與路徑 | 預期 |
|---|---|---|---|
| 未登入讀取使用者文件 | 未登入 | `get users/uidA` | 拒絕 |
| 未登入讀取收支 | 未登入 | `get users/uidA/transactions/test1` | 拒絕 |
| 本人讀取本人資料 | UID `uidA` | `get users/uidA/transactions/test1` | 允許 |
| 跨 UID 讀取 | UID `uidA` | `get users/uidB/transactions/test1` | 拒絕 |
| 本人新增合法收支 | UID `uidA` | 在 `users/uidA/transactions/test1` 建立合法欄位與數值 | 允許 |
| 跨 UID 寫入 | UID `uidA` | 在 `users/uidB/transactions/test1` 建立或更新 | 拒絕 |
| 無效收支金額 | UID `uidA` | 本人路徑，`amount` 為 `0`、負數或字串 | 拒絕 |
| 未知集合 | UID `uidA` | 例如 `other/test1` | 拒絕 |

建立文件時，`createdAt` 與 `updatedAt` 使用 server timestamp；更新時 `createdAt` 必須保留，`updatedAt` 使用新的 server timestamp。股票、外幣、負債及使用者文件也應各自測試本人允許、跨 UID 拒絕與錯誤欄位／數值拒絕。

## 網頁端驗收流程

1. 先在「本機測試模式」建立虛構收支、持股、外幣、現金與負債資料，按「下載本機備份」確認 JSON 備份可下載。
2. 點選「Google 登入」。首次登入應顯示該帳號的雲端資料；不應自動出現或匯入本機測試資料。
3. 點「匯入本機資料」，在確認視窗選「取消」；確認雲端資料未新增，且本機模式資料仍存在。
4. 再按「匯入本機資料」並確認；檢查列出的新增、略過與失敗筆數，並確認收支、持倉、外幣及負債計算正確。
5. 再匯入相同本機資料；已存在的文件應略過，既有雲端文件與本機資料都不應被覆寫或清除。若雲端已設定現金餘額，本機現金值也應略過。
6. 登出；確認財務工作區隱藏，前一帳號的雲端資料不留在畫面。
7. 使用另一個 Google 帳號登入；確認不會顯示第一個帳號資料。於第二個帳號新增虛構資料後，再切回第一個帳號確認資料仍各自隔離。
8. 登出後，如需檢視既有本機測試資料，必須明確選擇「進入本機測試模式」。

## 範圍限制

- 這些步驟不會部署 GitHub Pages 網站，也不會自動發布 Firestore Rules。
- Rules Playground 的草稿測試可先驗證規則；要讓真實 Firebase 專案的前端讀寫成功，必須由專案管理者確認並發布規則。
- 不使用 Firebase Admin SDK、服務帳戶金鑰或公開讀寫規則。
