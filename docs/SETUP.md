# 部署與三方 Agent 綁定指南（Cloudflare Workers + KV + OAuth 2.0 DCR + Google Drive + Garmin Personal API）

## 1. 取得 Garmin Connect Personal API Key
1. 登入 [Garmin Connect Web](https://connect.garmin.com/) → `Settings → Personal API Key → Create Key`。
2. 選擇效期（最長 1 年），立即妥善複製 `GCDC_...` Key（僅顯示一次）。
3. 記得在 App 的「月曆與設定」填寫到期日，系統會於到期前 14 天顯示全域提醒。

## 2. 建立 Google Cloud OAuth 憑證（同時支援 Drive 存取與單人 OAuth 2.0 白名單登入）
1. 在 Google Cloud Console 建立個人專案並啟用 **Google Drive API**。
2. 建立 OAuth 2.0 Client ID（Web Application），並在 **Authorized redirect URIs** 加入：
   - `https://venu4-health-lab-worker.<your-subdomain>.workers.dev/oauth/google-callback`
   - （若使用 OAuth Playground 取得初次 `GOOGLE_REFRESH_TOKEN`，亦暫時加入 `https://developers.google.com/oauthplayground`）
3. 授權 Scope 選 `https://www.googleapis.com/auth/drive.file` 與 `openid email`。
4. 取得一次 `GOOGLE_REFRESH_TOKEN` 供 Worker 背景排程寫入你的 `GarminHealthVault/`。

## 3. 建立 Cloudflare KV Namespace（快取 24h Garmin Token 與保存 OAuth DCR 授權）
```bash
cd apps/worker
npx wrangler kv namespace create VAULT_KV
```
將輸出的 `id` 填入 `apps/worker/wrangler.toml` 中的 `[[kv_namespaces]]` 區塊並取消註解：
```toml
[[kv_namespaces]]
binding = "VAULT_KV"
id = "<your-kv-namespace-id>"
```

## 4. 部署 Cloudflare Workers（含定時同步、OAuth 2.0 DCR 與 Remote MCP）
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
- OAuth 2.0 Discovery：`https://venu4-health-lab-worker.<your-subdomain>.workers.dev/.well-known/oauth-authorization-server`
- Garmin 實機端點診斷：`GET /api/garmin-diagnose`（也可直接在 App「月曆與設定」一鍵測試）

## 5. 綁定三大 AI Agent（ChatGPT / Meta Muse / Google Gemini）
Worker 已內建 **RFC 9728 / RFC 8414 / RFC 7591 OAuth 2.0 Dynamic Client Registration (DCR) + PKCE S256 + 單人 Google Email 白名單**。連上 `/mcp` 時會自動觸發安全授權流程：

- **ChatGPT**：`Settings → Plugins / Connected Apps → Add Custom MCP Server` → 填入 `https://.../mcp` → 系統自動透過 OAuth 2.0 DCR 導向你的 Google 帳號白名單核准（亦可改填 Bearer Token）。
- **Meta Muse**：`Settings → Connectors → Add Custom MCP` → 填入 `https://.../mcp` → 完成 OAuth 2.0 PKCE 授權。
- **Google Gemini**：
  - 若帳號已開通 Custom MCP：`Connected Apps → Add Custom App` 填入 `https://.../mcp`（或於 Gemini CLI / Antigravity 直接加入 MCP 設定）。
  - **雙保險 Drive 通道**：Worker 每次同步皆會在你的 Google Drive 自動維護：
    - `GarminHealthVault/daily/YYYY/YYYY-MM-DD.json`（逐日完整快照）
    - `GarminHealthVault/llm_library/latest_briefing.md`（近 14 日晨間摘要）
    - `GarminHealthVault/llm_library/monthly_YYYY-MM.md`（逐月 LLM 友善歸檔）
    - `GarminHealthVault/llm_library/all_time_weekly.csv`（全歷史數據）
    - `GarminHealthVault/reviews/ai_consult_log.md`（跨模型共享顧問記憶）

## 6. 部署 React PWA 前端（Cloudflare Pages / Vercel）
- 建置指令：`npm run build`
- 輸出目錄：`apps/web/dist`
- 環境變數：`VITE_API_BASE_URL` 與 `VITE_API_ACCESS_TOKEN`（也可留空，改在 App 內的「月曆與設定」隨時填寫與測試）

## 7. GitHub Actions 自動建置並發佈 Android APK（Release）

專案已內建 Capacitor Android 封裝與 [`.github/workflows/release-apk.yml`](../.github/workflows/release-apk.yml)。

### 觸發方式（二擇一）
1. **推 Tag 自動發佈**：
   ```bash
   git tag v0.3.0
   git push origin v0.3.0
   ```
2. **手動一鍵觸發**：到 GitHub Repo → `Actions` → `Release Android APK` → `Run workflow`（可自訂版本號，留空自動命名為 `v0.1.<run_number>`）。

### 選用：設定正式簽章 Keystore（保留資料無縫升級）
未設定 Secrets 時，Workflow 會自動產出可直接安裝的 `*-debug.apk`；若要產出正式簽章的 `*-release.apk`，請產生一次 Keystore 並設定以下 4 個 Repository Secrets：
```bash
keytool -genkey -v -keystore release-keystore.jks -keyalg RSA -keysize 2048 -validity 10000 -alias venu4
base64 -w 0 release-keystore.jks
```
- `ANDROID_KEYSTORE_BASE64`（上面輸出的 base64 字串）
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`（例如 `venu4`）
- `ANDROID_KEY_PASSWORD`
