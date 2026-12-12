# Venu 4 Health Lab

Garmin Venu 4 專業個人健康分析平台與跨 Agent（ChatGPT / Meta Muse / Google Gemini）協作中樞。

## 核心架構（方案 B1）

- **`packages/shared`**：共用型別契約 ＋ 純函式運動科學與統計引擎（`ln(rMSSD)` 60d SWC / 7d CV%、修正版 HRV×RHR 四象限、嚴格雙軌負荷 `sRPE-TL`＋有氧 `hrTSS PMC`、非對稱睡眠債與晝夜節律、T+1 滾動基線殘差歸因、5 大臨床紅旗 Veto、5 套專家 Prompt 協定）。
- **`apps/worker`**：Cloudflare Workers 統一後端，提供：
  - Garmin Connect Personal API 定時排程（`08:00 / 13:00 / 22:00 UTC+8`）與分段 Backfill
  - Google Drive `GarminHealthVault/` 雙軌歸檔（結構化 JSON ＋ LLM 友善 Markdown/CSV ＋ Audit/Undo）
  - 標準 Streamable HTTP **Remote MCP Server (`/mcp`)**（12 個讀寫工具，Garmin 原始生理數據嚴格唯讀、零刪除工具）
- **`apps/web`**：React 19 + Vite + Tailwind CSS v4 響應式 PWA（手機底部 4-Tab Bar、7 段按鈕 Hooper 微評估、上下同步三軌自律神經圖、雙軸 PMC、Bottom Sheet 科學解讀卡）。

## 快速啟動

```bash
npm install
npm test
npm run build
npm run dev:web
```

完整部署與 Garmin Personal API / Google Drive OAuth / ChatGPT・Meta Muse・Gemini MCP 綁定步驟，請見 [docs/SETUP.md](./docs/SETUP.md)。
