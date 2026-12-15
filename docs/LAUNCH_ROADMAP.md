# Garmin 狐狸教練（FoxCoach for Garmin）— 推廣與上架 Action Items

> 本文件記錄從「個人自架版」演進至「Google Play 公開上架與 AI 生態推廣」的階段性任務清單。
> 目前程式碼架構（`VaultCoordinator` Durable Object、OAuth 2.1 + PKCE、Google Drive 分區備份、Android Release 簽章、Health Connect 原生外掛）已為多租戶擴展預留基礎。

---

## Phase 0：品牌定調與個人實戰驗證（進行中）

- [x] 完成核心運動科學引擎（HRV 60 日 SWC 四象限、雙軌負荷 sRPE / PMC、跑步／羽球／重訓分析、每日熱量與步數數據頁）
- [x] 完成卡通小狐狸主角介面與 3 秒一鍵體感打卡
- [x] 完成 Google 一鍵登入、Google Drive 自動備份、永久 Android Release 簽章（支援原地覆蓋更新）
- [x] 完成遠端 MCP OAuth 2.1 強一致性驗證，成功打通 Gemini 直接讀寫
- [x] App 更名去單一型號化（`Garmin 狐狸教練` / `FoxCoach for Garmin`）並換上小狐狸專屬 App Icon
- [ ] 個人連續 14–21 天日常實戰：累積完整個人基線、實測 Gemini 語音／文字日常記錄與查詢體驗、修正細節痛點

---

## Phase 1：多租戶化與封測準備（讓一般用戶 30 秒開箱即用）

> 目標：新用戶下載 App 後只需「Google 一鍵登入 → 授權手錶」，**完全不需要**設定 Cloudflare、Google Cloud、Token 或伺服器網址。

- [ ] **後端多租戶資料庫隔離**
  - 將 `apps/worker/src/index.ts` 中 `VAULT_COORDINATOR.idFromName('single-user-vault')` 改為依登入用戶的 Google `sub` 隔離（`idFromName(user.sub)`）
  - 調整 `apps/worker/src/kv.ts` 的 OAuth 記錄鍵空間，確保多用戶 Token 與裝置資料完全隔離
- [ ] **帳號系統開放與封測控制**
  - 移除 `apps/worker/src/oauth.ts` 單人白名單 `ALLOWED_USER_EMAIL` 硬限制，改支援一般 Google 帳號註冊
  - 新增封測邀請碼或白名單表（方便先開放 10–30 位朋友測試）
  - 保留「你的健康資料備份在**你自己的 Google Drive**（`GarminHealthVault/`）」作為核心隱私賣點
- [ ] **正式網域與雲端部署升級**
  - 購買並綁定品牌網域（例如 `api.<brand>.app` 與 `mcp.<brand>.app/mcp`）
  - 升級 Cloudflare Workers Paid 方案（約 \$5/月）以解除免費版 Durable Objects 與請求量配額限制
- [ ] **App 內建一鍵連線 AI 引導**
  - 在「🤖 AI」分頁新增「連結 Gemini / ChatGPT」精靈：一鍵複製官方固定 MCP 網址 + 兩步驟圖文教學

---

## Phase 2：手錶數據來源商業化（脫離 Garmin 個人開發金鑰）

> ⚠️ Garmin Personal API Key（GCDC）僅限個人開發使用，不可讓上架用戶共用。上架採雙軌並行：

- [ ] **主線 A（零外部審核、最快上架）— Android Health Connect 完整化**
  - 補齊並優化 Android Health Connect 背景自動同步（步數、距離、樓層、熱量、睡眠階段、靜息心率、HRV、運動紀錄、智慧體重計）
  - 自動支援 Garmin / Samsung Galaxy Watch / Pixel Watch / 小米手環等多品牌裝置
- [ ] **主線 B（Garmin 深度專精）— 申請官方 Garmin Health API（Partner Program）**
  - 以工作室／個人品牌名義送件申請 Garmin Health API（免費，需附產品介紹與隱私權政策）
  - 實作正式 Garmin OAuth 2.0 授權按鈕（用戶在 App 內點「連結 Garmin」登入即完成）
  - 串接 Garmin Webhook / Ping 即時推播（取代定時輪詢，手錶一同步資料即刻進站）
- [ ] **未來擴充預留**
  - iOS 版本（Capacitor iOS + Apple HealthKit）評估與排程

---

## Phase 3：Google Play 上架與審核合規檢核

- [ ] **官網與法律頁面**
  - 上線簡易 Landing Page（產品介紹、小狐狸截圖、常見問題）
  - 發布正式 **隱私權政策（Privacy Policy）** 與 **服務條款（Terms of Service）**
  - 建立 **帳號與雲端資料一鍵刪除** 功能與網頁說明（Google Play 強制規定）
- [ ] **商標與商店命名合規**
  - 確認商店標題採非官方命名規範（例如 `FoxCoach — Garmin 運動與健康數據教練` 或 `狐狸教練 · 健康與運動數據分析`），避免侵犯 Garmin 商標
  - 商店說明與 App 內明確標註「獨立第三方運動科學工具，與 Garmin Ltd. 無隸屬關係」與「非醫療診斷器材」免責聲明
- [ ] **Google OAuth 正式驗證（Verification）**
  - 僅保留最小必要權限（`openid email https://www.googleapis.com/auth/drive.file`）
  - 錄製 1 分鐘授權與 Google Drive 備份操作影片並送審，消除登入時的「未驗證應用程式」警示
- [ ] **Google Play Console 發布流程**
  - 填寫 Health Connect 權限聲明表（宣告使用情境與資料留存規則）
  - GitHub Actions 補上 `.aab`（Android App Bundle）簽章建置流程
  - 執行 Play Console 內部測試 → 封閉測試（滿足個人開發者 12 位測試者 × 14 天規則）→ 正式上架

---

## Phase 4：AI 生態深度整合與推廣成長

- [ ] **AI 平台官方目錄上架（達成如 Google 日曆般的開關體驗）**
  - 申請加入 **Google Gemini Connected Apps** 官方目錄（用戶在 Gemini 設定清單一鍵開啟，免貼 MCP 網址）
  - 申請加入 **OpenAI ChatGPT Apps Directory**（同步觸及 ChatGPT 用戶）
- [ ] **Android 16+ `AppFunctions` 原生整合**
  - 上架 Google Play（`.aab`）後啟用 `AppFunctions`，讓手機端 Gemini 可直接於本機呼喚 App 查詢與寫入
- [ ] **商業與定價模式設計**
  - **Free 免費版**：本機 Health Connect 看板、小狐狸每日打卡、基礎步數／睡眠／運動圖表
  - **Pro 訂閱制**：Garmin 官方深度同步、Google Drive 雲端自動備份、Gemini / ChatGPT / Muse 跨平台 MCP AI 教練
- [ ] **社群與口碑推廣**
  - 製作 App 內「分享今日小狐狸戰力圖卡」功能（適合發 IG / Threads / 跑團）
  - 針對台灣 Garmin 跑者、羽球、重訓社群（PTT Road_Running / MuscleBeach / Threads / FB 社團）發布實測分享與封測邀請
  - 整理中英文展示頁上架 Product Hunt / Reddit (`r/Garmin`) 收集國際用戶回饋
