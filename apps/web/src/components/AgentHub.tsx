import { useState } from 'react';
import { buildExpertPrompt, type AgentSource, type ExpertProtocolId } from '@venu4/shared';
import { getMcpEndpointUrl, type DashboardBundle } from '../api';

interface Props {
  bundle: DashboardBundle;
  initialProtocol?: ExpertProtocolId;
  onSaveManualReview: (review: {
    protocol: ExpertProtocolId;
    sourceAgent: AgentSource;
    title: string;
    summary: string;
  }) => void;
  onUndoAudit: (auditId: string) => void;
}

const PROTOCOLS: Array<{ id: ExpertProtocolId; label: string }> = [
  { id: 'daily', label: '🌅 晨間處方 (≤150字)' },
  { id: 'stress', label: '🧠 壓力與身心診斷' },
  { id: 'pmc', label: '🏋️ 雙軌 PMC 與體態' },
  { id: 'experiment', label: '🧪 N-of-1 行為實驗' },
  { id: 'longitudinal', label: '📂 跨期深度研究' },
];

export function AgentHub({ bundle, initialProtocol = 'daily', onSaveManualReview, onUndoAudit }: Props) {
  const [protocol, setProtocol] = useState<ExpertProtocolId>(initialProtocol);
  const [mode, setMode] = useState<'mcp' | 'manual'>('mcp');
  const [includePrev, setIncludePrev] = useState(true);
  const [writeBack, setWriteBack] = useState(true);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteSource, setPasteSource] = useState<AgentSource>('gemini');
  const [pasteText, setPasteText] = useState('');

  const latestRecord = bundle.records[bundle.records.length - 1];
  const latestHrv = bundle.hrvSeries[bundle.hrvSeries.length - 1];
  const latestSrpe = bundle.srpeTrack[bundle.srpeTrack.length - 1];
  const latestPmc = bundle.pmcTrack[bundle.pmcTrack.length - 1];

  const promptText =
    latestRecord && latestHrv && latestSrpe && latestPmc
      ? buildExpertPrompt({
          protocol,
          mode,
          includePreviousConstraints: includePrev,
          requestMcpWriteBack: mode === 'mcp' && writeBack,
          latestRecord,
          latestHrv,
          readiness: bundle.readiness,
          latestSrpe,
          latestPmc,
          zones: bundle.zones,
          sleep: bundle.sleep,
          body: bundle.body,
          sportBreakdown: bundle.sportBreakdown,
          recentReviews: bundle.reviews,
          activeExperiments: bundle.experiments,
        })
      : '目前資料庫尚無同步紀錄。請先前往「月曆與設定」完成首次 Garmin 或 Android Health Connect 同步，再產生專家分析 Prompt。';

  const mcpUrl = getMcpEndpointUrl();

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="space-y-4">
      {/* Collapsible MCP Setup & Audit Strip */}
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setMcpOpen((v) => !v)}
          className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs cursor-pointer"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-[var(--success)]" />
            <strong className="text-sm">Remote MCP 中樞（ChatGPT / Meta Muse / Gemini）</strong>
            <span className="text-[var(--muted)]">
              {bundle.storageMode === 'google_drive' || bundle.storageMode === 'google_drive_do'
                ? 'Google Drive 連線中'
                : '本地示範模式'}
            </span>
          </div>
          <span className="text-[var(--primary)] font-medium">{mcpOpen ? '收折 ▲' : '展開設定與寫入稽核 ▾'}</span>
        </button>

        {mcpOpen && (
          <div className="px-4 pb-4 pt-2 border-t border-[var(--border)] space-y-3 text-xs">
            <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] flex items-center justify-between gap-2">
              <code className="truncate">{mcpUrl}</code>
              <button
                type="button"
                onClick={() => handleCopy(mcpUrl)}
                className="px-3 py-1.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] shrink-0 cursor-pointer"
              >
                複製 URL
              </button>
            </div>
            <div className="space-y-1.5">
              <div className="font-medium text-[var(--muted)]">Agent 寫入稽核與版本還原（Garmin 原始數據嚴格唯讀）</div>
              {bundle.auditLogs.slice(0, 6).map((a) => (
                <div
                  key={a.id}
                  className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div>
                      <strong>{a.writtenBy}</strong> → <code>{a.tool}</code>
                    </div>
                    <div className="text-[var(--muted)] mt-0.5">{a.undone ? '已還原此寫入版本' : a.diffSummary}</div>
                  </div>
                  <button
                    type="button"
                    disabled={a.undone}
                    onClick={() => onUndoAudit(a.id)}
                    className="px-2.5 py-1 rounded border border-[var(--border)] cursor-pointer disabled:opacity-50"
                  >
                    {a.undone ? '已還原 ✓' : '還原 Undo'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Prompt Studio */}
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">5 大專業顧問協定 Prompt Studio</h2>
            <p className="text-xs text-[var(--muted)]">內建反幻覺、樣本門檻與跨模型不衝突護欄</p>
          </div>
          <div className="flex items-center gap-1 bg-[var(--bg)] border border-[var(--border)] rounded-lg p-0.5 text-xs shrink-0">
            <button
              type="button"
              onClick={() => setMode('mcp')}
              className={`px-3 py-1.5 rounded-md cursor-pointer ${
                mode === 'mcp' ? 'bg-[var(--card)] font-semibold border border-[var(--border)]' : 'text-[var(--muted)]'
              }`}
            >
              MCP 觸發指令
            </button>
            <button
              type="button"
              onClick={() => setMode('manual')}
              className={`px-3 py-1.5 rounded-md cursor-pointer ${
                mode === 'manual' ? 'bg-[var(--card)] font-semibold border border-[var(--border)]' : 'text-[var(--muted)]'
              }`}
            >
              手動貼上完整版
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto">
          {PROTOCOLS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setProtocol(p.id)}
              className={`whitespace-nowrap px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                protocol === p.id
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]'
                  : 'bg-[var(--bg)] text-[var(--muted)] border-[var(--border)]'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <pre className="p-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs whitespace-pre-wrap font-mono leading-relaxed max-h-[280px] overflow-y-auto">
          {promptText}
        </pre>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--muted)]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={includePrev} onChange={(e) => setIncludePrev(e.target.checked)} />
              銜接跨模型約束
            </label>
            {mode === 'mcp' && (
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={writeBack} onChange={(e) => setWriteBack(e.target.checked)} />
                要求呼叫 <code>save_ai_review</code>
              </label>
            )}
          </div>
          <div className="flex items-center gap-2">
            {mode === 'manual' && (
              <button
                type="button"
                onClick={() => setPasteOpen(true)}
                className="px-3 py-2 rounded-lg text-xs font-medium bg-[var(--secondary)] text-[var(--secondary-fg)] cursor-pointer"
              >
                + 手動貼回 AI 結論
              </button>
            )}
            <button
              type="button"
              onClick={() => handleCopy(promptText)}
              className="px-4 py-2 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
            >
              {copied ? '已複製 ✓' : '一鍵複製 Prompt'}
            </button>
          </div>
        </div>
      </div>

      {/* Shared Cross-Model Review Timeline */}
      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">跨模型共享顧問時間軸</h2>
          <button type="button" onClick={() => setPasteOpen(true)} className="text-xs text-[var(--primary)] font-medium cursor-pointer">
            + 手動新增紀錄
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          {bundle.reviews.map((r) => (
            <div key={r.id} className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                  {r.date} · {r.title}
                </span>
                <span className="px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--secondary-fg)] shrink-0">
                  {r.sourceAgent}
                </span>
              </div>
              <p className="text-[var(--muted)] leading-relaxed">{r.summary}</p>
            </div>
          ))}
        </div>
      </div>

      {pasteOpen && (
        <div
          onClick={() => setPasteOpen(false)}
          className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg bg-[var(--card)] border border-[var(--border)] rounded-t-2xl sm:rounded-2xl p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">手動貼回 AI 顧問結論（寫入共享記憶）</h3>
              <button type="button" onClick={() => setPasteOpen(false)} className="px-2.5 py-1 rounded border border-[var(--border)] cursor-pointer">
                關閉
              </button>
            </div>
            <label className="block space-y-1">
              <span>來源模型</span>
              <select
                value={pasteSource}
                onChange={(e) => setPasteSource(e.target.value as AgentSource)}
                className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
              >
                <option value="gemini">Google Gemini</option>
                <option value="gpt">ChatGPT</option>
                <option value="muse">Meta Muse</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span>重點摘要</span>
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="貼上本次 AI 顧問結論與下週約束..."
                className="w-full p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]"
              />
            </label>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  if (!pasteText.trim()) return;
                  onSaveManualReview({
                    protocol,
                    sourceAgent: pasteSource,
                    title: PROTOCOLS.find((p) => p.id === protocol)?.label ?? '手動顧問紀錄',
                    summary: pasteText.trim(),
                  });
                  setPasteText('');
                  setPasteOpen(false);
                }}
                className="px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium cursor-pointer"
              >
                寫入共享時間軸
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
