import { useState } from 'react';
import { buildExpertPrompt, type AgentSource, type ExpertProtocolId } from '@venu4/shared';
import { getMcpEndpointUrl, type DashboardBundle } from '../api';
import { FoxMascot } from './FoxMascot';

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

const PROTOCOLS: Array<{ id: ExpertProtocolId; icon: string; label: string }> = [
  { id: 'daily', icon: '🌅', label: '晨間處方' },
  { id: 'pmc', icon: '🏃', label: '運動負荷' },
  { id: 'stress', icon: '🧠', label: '壓力診斷' },
  { id: 'experiment', icon: '🧪', label: '行為實驗' },
  { id: 'longitudinal', icon: '📂', label: '長期趨勢' },
];

export function AgentHub({
  bundle,
  initialProtocol = 'daily',
  onSaveManualReview,
  onUndoAudit,
}: Props) {
  const [protocol, setProtocol] = useState<ExpertProtocolId>(initialProtocol);
  const [mode, setMode] = useState<'mcp' | 'manual'>('mcp');
  const [includePrev, setIncludePrev] = useState(true);
  const [writeBack, setWriteBack] = useState(true);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mcpCopied, setMcpCopied] = useState(false);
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
      : '尚無同步紀錄，請先點右上角 ⚙️ 完成首次同步。';

  const mcpUrl = getMcpEndpointUrl();
  const isDriveConnected =
    bundle.storageMode === 'google_drive' || bundle.storageMode === 'google_drive_do';

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleCopyMcp = async () => {
    try {
      await navigator.clipboard.writeText(mcpUrl);
      setMcpCopied(true);
      setTimeout(() => setMcpCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-5">
      {/* Main Cartoon Coach Prompt Card */}
      <div className="cartoon-hero p-5 space-y-4">
        <div className="flex items-center gap-3.5">
          <FoxMascot light={bundle.readiness.light} size="sm" />
          <div className="min-w-0">
            <h2 className="text-lg font-black tracking-tight">AI 運動科學教練</h2>
            <p className="text-xs font-bold text-[var(--muted)]">
              選主題 → 一鍵餵給 Gemini / ChatGPT / Muse
            </p>
          </div>
        </div>

        {/* 5 Protocol 3D Chips */}
        <div className="flex flex-wrap gap-2">
          {PROTOCOLS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setProtocol(p.id)}
              className={`btn-3d px-3.5 py-2 text-xs ${
                protocol === p.id ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
              }`}
            >
              <span>{p.icon}</span>
              <span>{p.label}</span>
            </button>
          ))}
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setMode('mcp')}
            className={`btn-3d py-2 text-xs ${
              mode === 'mcp' ? 'btn-3d-soft' : 'btn-3d-ghost text-[var(--muted)]'
            }`}
          >
            🔌 MCP 直連指令
          </button>
          <button
            type="button"
            onClick={() => setMode('manual')}
            className={`btn-3d py-2 text-xs ${
              mode === 'manual' ? 'btn-3d-soft' : 'btn-3d-ghost text-[var(--muted)]'
            }`}
          >
            📋 完整數據快照
          </button>
        </div>

        {/* Giant Primary Copy CTA */}
        <button
          type="button"
          onClick={handleCopyPrompt}
          className={`btn-3d w-full py-3.5 text-sm ${copied ? 'btn-3d-green' : 'btn-3d-primary'}`}
        >
          {copied ? '已複製到剪貼簿 ✓ 去貼給 AI 吧！' : '✨ 一鍵複製專家 Prompt'}
        </button>

        {/* Compact Options + Collapsible Preview */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[var(--muted)] pt-1">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includePrev}
                onChange={(e) => setIncludePrev(e.target.checked)}
                className="accent-[var(--primary)]"
              />
              銜接既有約束
            </label>
            {mode === 'mcp' && (
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={writeBack}
                  onChange={(e) => setWriteBack(e.target.checked)}
                  className="accent-[var(--primary)]"
                />
                自動寫回紀錄
              </label>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            className="text-[var(--primary)] font-extrabold cursor-pointer"
          >
            {previewOpen ? '收起預覽 ▲' : '預覽內容 ▾'}
          </button>
        </div>

        {previewOpen && (
          <pre className="p-3.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs whitespace-pre-wrap font-mono leading-relaxed max-h-[260px] overflow-y-auto">
            {promptText}
          </pre>
        )}
      </div>

      {/* Shared Cross-Model Review Timeline */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-base font-black">顧問筆記時間軸</h3>
          <button
            type="button"
            onClick={() => setPasteOpen(true)}
            className="btn-3d btn-3d-soft px-3 py-1.5 text-xs"
          >
            + 貼回 AI 結論
          </button>
        </div>

        {bundle.reviews.length > 0 ? (
          <div className="space-y-2.5">
            {bundle.reviews.slice(0, 6).map((r) => (
              <div key={r.id} className="cartoon-card p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black text-sm">
                    {r.date.slice(5)} · {r.title}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-[11px] font-extrabold uppercase shrink-0">
                    {r.sourceAgent}
                  </span>
                </div>
                <p className="text-xs font-bold text-[var(--muted)] leading-relaxed">{r.summary}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="cartoon-card p-6 text-center text-xs font-bold text-[var(--muted)]">
            尚無 AI 顧問筆記
          </div>
        )}
      </section>

      {/* Collapsible MCP Endpoint & Audit Undo */}
      <div className="cartoon-card overflow-hidden">
        <button
          type="button"
          onClick={() => setMcpOpen((v) => !v)}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-xs font-extrabold cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                isDriveConnected ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'
              }`}
            />
            <span>Remote MCP 連線與寫入還原</span>
          </div>
          <span className="text-[var(--primary)]">{mcpOpen ? '收折 ▲' : '展開 ▾'}</span>
        </button>

        {mcpOpen && (
          <div className="px-4 pb-4 pt-2 border-t-2 border-[var(--bg)] space-y-3 text-xs">
            <div className="p-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] flex items-center justify-between gap-2">
              <code className="truncate font-bold">{mcpUrl}</code>
              <button
                type="button"
                onClick={handleCopyMcp}
                className="btn-3d btn-3d-soft px-3 py-1 text-xs shrink-0"
              >
                {mcpCopied ? '已複製 ✓' : '複製'}
              </button>
            </div>
            <div className="space-y-2">
              <div className="font-extrabold text-[var(--muted)]">近期寫入稽核（支援還原）</div>
              {bundle.auditLogs.slice(0, 5).map((a) => (
                <div
                  key={a.id}
                  className="p-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-extrabold">
                      {a.writtenBy} → <code>{a.tool}</code>
                    </div>
                    <div className="text-[var(--muted)] font-bold truncate">
                      {a.undone ? '已還原' : a.diffSummary}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={a.undone}
                    onClick={() => onUndoAudit(a.id)}
                    className="btn-3d btn-3d-ghost px-2.5 py-1 text-xs shrink-0"
                  >
                    {a.undone ? '已還原' : '還原'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Paste Manual AI Review Modal */}
      {pasteOpen && (
        <div
          onClick={() => setPasteOpen(false)}
          className="fixed inset-0 bg-slate-900/55 backdrop-blur-[2px] z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg bg-[var(--card)] border-t-[3px] sm:border-[2.5px] sm:border-b-[6px] border-[var(--ink)] rounded-t-3xl sm:rounded-3xl p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black">貼回 AI 顧問結論</h3>
              <button
                type="button"
                onClick={() => setPasteOpen(false)}
                className="btn-3d btn-3d-ghost px-3 py-1 text-xs"
              >
                ✕
              </button>
            </div>
            <label className="block space-y-1 font-extrabold">
              <span>來源模型</span>
              <select
                value={pasteSource}
                onChange={(e) => setPasteSource(e.target.value as AgentSource)}
                className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold"
              >
                <option value="gemini">Google Gemini</option>
                <option value="gpt">ChatGPT</option>
                <option value="muse">Meta Muse</option>
              </select>
            </label>
            <label className="block space-y-1 font-extrabold">
              <span>重點摘要</span>
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="貼上 AI 建議與下週訓練重點..."
                className="w-full p-3 rounded-xl bg-[var(--bg)] border-2 border-[var(--border)] font-bold"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                if (!pasteText.trim()) return;
                onSaveManualReview({
                  protocol,
                  sourceAgent: pasteSource,
                  title: PROTOCOLS.find((p) => p.id === protocol)?.label ?? '顧問紀錄',
                  summary: pasteText.trim(),
                });
                setPasteText('');
                setPasteOpen(false);
              }}
              className="btn-3d btn-3d-green w-full py-3 text-sm"
            >
              儲存到顧問時間軸 ✓
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
