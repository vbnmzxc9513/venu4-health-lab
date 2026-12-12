# 部署與三方 Agent 綁定指南（Cloudflare Workers + Google Drive + Garmin Personal API）

## 1. 取得 Garmin Connect Personal API Key
1. 登入 [Garmin Connect Web](https://connect.garmin.com/) → `Settings → Personal API Key → Create Key`。
2. 選擇效期（最長 1 年），立即妥善複製 `GCDC_...` Key（僅顯示一次）。
3. 記得在 App 的「月曆與設定」填寫到期日，系統會於到期前 14 天顯示全域提醒。

## 2. 建立 Google Drive OAuth 憑證（讓 Worker 讀寫你的 `GarminHealthVault/`）
1. 在 Google Cloud Console 建立個人專案並啟用 **Google Drive API**。
2. 建立 OAuth 2.0 Client ID（Web Application），授權 Scope 選 `https://www.googleapis.com/auth/drive.file`。
3. 以 OAuth Playground 或本機腳本取得一次 `GOOGLE_REFRESH_TOKEN`。

## 3. 部署 Cloudflare Workers（含定時同步與 Remote MCP）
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

部署完成後，你會得到專屬端點：`https://venu4-health-lab-worker.<your-subdomain>.workers.dev`
- REST API 給前端：`VITE_API_BASE_URL=https://venu4-health-lab-worker.<your-subdomain>.workers.dev`
- Remote MCP 端點：`https://venu4-health-lab-worker.<your-subdomain>.workers.dev/mcp`

## 4. 部署 React PWA 前端（Cloudflare Pages / Vercel）
- 建置指令：`npm run build`
- 輸出目錄：`apps/web/dist`
- 環境變數：`VITE_API_BASE_URL` 與 `VITE_API_ACCESS_TOKEN`

## 5. 綁定三大 AI Agent（ChatGPT / Meta Muse / Google Gemini）
- **ChatGPT**：`Settings → Plugins / Connected Apps → Add Custom MCP Server` → 填入 `https://.../mcp` 與 Bearer Token。
- **Meta Muse**：`Settings → Connectors → Add Custom MCP` → 填入 `https://.../mcp` 與認證資訊。
- **Google Gemini**：
  - 若帳號已開通 Custom MCP：`Connected Apps → Add Custom App` 填入 `https://.../mcp`（或於 Gemini CLI / Antigravity 直接加入 MCP 設定）。
  - 雙保險通道：Worker 每次同步都會在你的 Google Drive 自動刷新 `GarminHealthVault/llm_library/latest_briefing.md`、`all_time_weekly.csv` 與 `reviews/ai_consult_log.md`，Gemini 原生 Drive 連接器隨時可直接讀取！
