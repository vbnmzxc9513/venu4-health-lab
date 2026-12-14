# 部署與三方 Agent 綁定指南（Google Drive 主權資料庫 ＋ 單寫者 Durable Object ＋ OAuth 2.0 DCR ＋ Android Health Connect）

## 1. 取得 Garmin Connect Personal API Key
1. 登入 [Garmin Connect Web](https://connect.garmin.com/) → `Settings → Personal API Key → Create Key`。
2. 選擇效期（最長 1 年），立即妥善複製 `GCDC_...` Key（僅顯示一次）。
3. 在 App「月曆與設定」填寫到期日，系統將於到期前 14 天顯示全域提醒。

## 2. 建立 Google Cloud OAuth 憑證（**務必切至 `In production` 避免 7 天失效**）
1. 在 Google Cloud Console 建立個人專案並啟用 **Google Drive API**。
2. 設定 **OAuth consent screen**：
   - Scope 僅勾選非敏感的 `https://www.googleapis.com/auth/drive.file` 與 `openid email`。
   - **重要**：請將 Publishing status 從 `Testing` 切換為 **`In production`**（`Testing` 模式下 Refresh Token 每 7 天就會自動失效！僅使用 `drive.file` 通常不需額外敏感權限審查）。
3. 建立 OAuth 2.0 Client ID（Web Application），並在 **Authorized redirect URIs** 加入：
   - `https://venu4-health-lab-worker.<your-subdomain>.workers.dev/oauth/google-callback`
4. 取得一次 `GOOGLE_REFRESH_TOKEN` 供 Worker 背景同步你的 `GarminHealthVault/`。

### Google Drive 分月主權資料結構（v0.4.0）
Worker 會以小檔分區方式自動維護於你的 Google Drive，換手機或重建 Worker 皆可無痛完整還原，且永不觸及 5MB 單檔上限：
- `GarminHealthVault/state/meta.json`（個人生理校準、健康事件、顧問結論、實驗、同步健康狀態）
- `GarminHealthVault/monthly/YYYY-MM.json`（逐月合併紀錄：Garmin ＋ Android Health Connect ＋ 獨立 `dayFlags` ＋ Hooper）
- `GarminHealthVault/raw/garmin_YYYY-MM.json` & `hc_YYYY-MM.json`（原始 payload 留存，防未來 Schema 改版）
- `GarminHealthVault/audit/YYYY-MM.jsonl`（無 50 筆上限的完整操作日誌，支援全類型真 Undo）
- `GarminHealthVault/llm_library/latest_briefing.md`、`monthly_YYYY-MM.md`、`all_time_daily.csv`

## 3. 建立 Cloudflare KV Namespace（正式環境必填）
```bash
cd apps/worker
npx wrangler kv namespace create VAULT_KV
```
將輸出的 `id` 填入 [`apps/worker/wrangler.toml`](../apps/worker/wrangler.toml) 的 `[[kv_namespaces]]` 並取消註解。
（`VaultCoordinator` SQLite Durable Object 綁定與 `v1` migration 已預先設定完成，Workers Free 與 Paid 皆支援。）

## 4. 部署 Cloudflare Workers
```bash
cd apps/worker
npx wrangler secret put GARMIN_PERSONAL_API_KEY
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REFRESH_TOKEN
npx wrangler secret put ALLOWED_USER_EMAIL
npx wrangler secret put API_ACCESS_TOKEN
npx wrangler deploy
```

> **安全提醒（Fail-Closed）**：正式環境（`ENVIRONMENT = "production"`）若未設定 `API_ACCESS_TOKEN` / `ALLOWED_USER_EMAIL` 或未綁定 `VAULT_KV`，伺服器會直接拒絕請求，絕不開放未授權存取。

## 5. 綁定三大 AI Agent（ChatGPT / Meta Muse / Google Gemini）
Worker 內建加固版 **OAuth 2.0 DCR + PKCE S256 + 90 天 Refresh Token 輪替 + Redirect Host 白名單 + 明確同意確認頁**：
- **ChatGPT**：`Settings → Plugins / Connected Apps → Add Custom MCP Server` → 填入 `https://.../mcp`。
- **Meta Muse**：`Settings → Connectors → Add Custom MCP` → 填入 `https://.../mcp`。
- **Google Gemini**：
  - 若開通 Custom MCP：`Connected Apps → Add Custom App` 填入 `https://.../mcp`。
  - **雙保險 Drive 通道**：Gemini 原生 Drive 連接器可直接讀取 `GarminHealthVault/llm_library/latest_briefing.md`、`monthly_YYYY-MM.md` 與 `all_time_daily.csv`。
- 你隨時可在 App「月曆與設定」的 **已授權 AI Agent Token 管理** 一鍵撤銷任一 Agent 授權。

## 6. Android APK、安全簽章與 Android Health Connect
- **絕不內嵌主金鑰**：公開 APK 與 PWA 建置**不會**帶入 `API_ACCESS_TOKEN`；安裝 APK 後請於 App「月曆與設定」手動輸入 Worker 網址與 Token（僅存於你的手機）。
- **建議設定固定簽章 Keystore**（確保未來升級可直接覆蓋安裝而不必移除重裝）：
  ```bash
  keytool -genkey -v -keystore release-keystore.jks -keyalg RSA -keysize 2048 -validity 10000 -alias venu4
  base64 -w 0 release-keystore.jks
  ```
  於 GitHub Repo Secrets 加入：`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。
- **Android Health Connect 原生唯讀匯流（v0.5.0 已內建）**：APK 已直接內建 Google Jetpack `androidx.health.connect:connect-client:1.1.0` 原生外掛與 Android 14+ 隱私說明頁。安裝後在 App「月曆與設定」點擊 **「授權 Health Connect」→「同步 7 天」**，即可直接讀取手機端藍牙體重計、體脂、步數、睡眠與第三方運動並自動與 Garmin Venu 4 智慧合併。
- **可選：GitHub Actions 自動部署 Cloudflare Worker**：於 GitHub Repo Secrets 加入 `CLOUDFLARE_API_TOKEN`（與 `CLOUDFLARE_ACCOUNT_ID`），推送 `main` 更新 `apps/worker/**` 時會由 [`.github/workflows/deploy-worker.yml`](../.github/workflows/deploy-worker.yml) 自動驗證並執行 `wrangler deploy`。
