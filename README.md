# Garmin 狐狸教練（FoxCoach for Garmin）

Garmin 穿戴裝置與運動科學個人健康分析平台，整合 Android Health Connect、Google Drive 私人備份與跨 Agent（Google Gemini / ChatGPT / Meta Muse）Remote MCP 協作中樞。

## 核心架構（方案 B1）

- **`packages/shared`**：共用型別契約 ＋ 純函式運動科學與統計引擎（`ln(rMSSD)` 60d SWC / 7d CV%、修正版 HRV×RHR 四象限、嚴格雙軌負荷 `sRPE-TL`＋有氧 `hrTSS PMC`、非對稱睡眠債與晝夜節律、T+1 滾動基線殘差歸因、5 大臨床紅旗 Veto、5 套專家 Prompt 協定）。
- **`apps/worker`**：Cloudflare Workers 統一後端（Durable Object SQLite + KV），提供：
  - Garmin Connect Personal API 定時排程（`08:00 / 13:00 / 22:00 UTC+8`）與分段 Backfill
  - Google Drive `GarminHealthVault/` 雙軌歸檔（結構化 JSON ＋ LLM 友善 Markdown/CSV ＋ Audit/Undo）
  - 標準 Streamable HTTP **Remote MCP Server (`/mcp`)**（12 個讀寫工具，Garmin 原始生理數據嚴格唯讀、零刪除工具）
- **`apps/web`**：React 19 + Vite + Tailwind CSS v4 + Capacitor Android App（卡通小狐狸主角、今日／數據／運動／趨勢／AI 五大分頁、3 秒一鍵體感打卡、Google 一鍵登入與 Android Health Connect 原生整合）。

## 快速啟動

```bash
npm install
npm test
npm run build
npm run dev:web
```

- 完整部署與 Garmin Personal API / Google Drive OAuth / Gemini・ChatGPT・Meta Muse MCP 綁定步驟，請見 [docs/SETUP.md](./docs/SETUP.md)。
- 公開上架、多租戶化、Garmin Health API 與 AI 生態推廣行動清單，請見 [docs/LAUNCH_ROADMAP.md](./docs/LAUNCH_ROADMAP.md)。
