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

const PROTOCOLS: Array<{
  id: ExpertProtocolId;
  icon: string;
  label: string;
  tagline: string;
  steps?: string[];
}> = [
  {
    id: 'daily',
    icon: '🌅',
    label: '每日趨勢與盲點',
    tagline: '交叉判讀近 30 天生理斜率、好壞日行為差異與跨運動負荷，主動抓出你可能沒察覺的身體變化。',
    steps: ['① 趨勢脈絡', '② 隱藏盲點', '③ 2–3天微調', '④ 轉折雷達'],
  },
  {
    id: 'pmc',
    icon: '🏃',
    label: '運動負荷覆盤',
    tagline: '拆解全運動原始細項負荷、心率強度與恢復平衡，規劃下週最聰明的推進節奏。',
  },
  {
    id: 'stress',
    icon: '🧠',
    label: '壓力落差診斷',
    tagline: '比對主觀體感與客觀 HRV／夜間壓力／Body Battery 回充率，區分生理耗損與心理過載。',
  },
  {
    id: 'experiment',
    icon: '🧪',
    label: '行為實驗',
    tagline: '從 T+1 行為關聯找出最高槓桿變因，設計或驗收 14 天 N-of-1 個人實驗。',
  },
  {
    id: 'longitudinal',
    icon: '📂',
    label: '長期趨勢研究',
    tagline: '檢視半年至一年的 RHR/HRV 適應、多運動跨季切換代價與睡眠節律演變。',
  },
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
  const [expandedReviewId, setExpandedReviewId] = useState<string | null>(null);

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
          records: bundle.records,
          hrvSeries: bundle.hrvSeries,
          srpeTrack: bundle.srpeTrack,
          pmcTrack: bundle.pmcTrack,
          attribution: bundle.attribution,
        })
      : '尚無同步紀錄，請先點右上角 ⚙️ 完成首次同步。';

  const activeProtocolMeta = PROTOCOLS.find((p) => p.id === protocol) ?? PROTOCOLS[0]!;
  const activeConstraintsCount = bundle.reviews
    .slice(0, 3)
    .flatMap((r) => r.activeConstraints).length;
  const sportsCount = bundle.sportBreakdown?.categories?.length ?? 0;

  const mcpUrl = getMcpEndpointUrl();
  const isDriveConnected =
    bundle.storageMode === 'google_drive' || bundle.storageMode === 'google_drive_do';

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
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
      <div className="cartoon-hero p-4 sm:p-5 space-y-4">
        <div className="flex items-center gap-3.5">
          <FoxMascot light={bundle.readiness.light} size="sm" />
          <div className="min-w-0">
            <h2 className="text-lg font-black tracking-tight">AI 運動科學教練</h2>
            <p className="text-xs font-bold text-[var(--muted)]">
              選主題 → 一鍵餵給 Gemini / ChatGPT / Muse 做深度洞察
            </p>
          </div>
        </div>

        {/* 5 Protocol 3D Chips */}
        <div className="flex flex-wrap gap-1.5">
          {PROTOCOLS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setProtocol(p.id)}
              className={`btn-3d px-3 py-1.5 text-xs ${
                protocol === p.id ? 'btn-3d-primary' : 'btn-3d-ghost text-[var(--muted)]'
              }`}
            >
              <span>{p.icon}</span>
              <span>{p.label}</span>
            </button>
          ))}
        </div>

        {/* Plain-Chinese Protocol Preview + Live Packed Context Pills */}
        <div className="p-3 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] space-y-2">
          <p className="text-xs font-bold text-[var(--fg)] leading-relaxed">
            {activeProtocolMeta.tagline}
          </p>
          {activeProtocolMeta.steps && (
            <div className="flex flex-wrap gap-1">
              {activeProtocolMeta.steps.map((st) => (
                <span
                  key={st}
                  className="px-2 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-[10px] font-black"
                >
                  {st}
                </span>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px] font-extrabold text-[var(--muted)] tabular-nums">
            <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
              📅 涵蓋 {Math.min(30, bundle.records.length)} 天軌跡
            </span>
            {latestHrv?.hrvMs !== null && latestHrv?.hrvMs !== undefined && (
              <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                ❤️ 昨夜 HRV {latestHrv.hrvMs}ms
              </span>
            )}
            {sportsCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                🏅 {sportsCount} 項運動
              </span>
            )}
            {activeConstraintsCount > 0 && includePrev && (
              <span className="px-2 py-0.5 rounded-full bg-[var(--card)] border border-[var(--border)]">
                📌 銜接 {activeConstraintsCount} 條既有建議
              </span>
            )}
          </div>
        </div>

        {/* Mode Switch with Plain Subtitles */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setMode('mcp')}
            className={`btn-3d py-2 px-2 text-xs flex-col gap-0.5 ${
              mode === 'mcp' ? 'btn-3d-soft' : 'btn-3d-ghost text-[var(--muted)]'
            }`}
          >
            <span>🔌 MCP 自動讀最新數據</span>
            <span className="text-[10px] font-bold opacity-80">已連好 Remote MCP</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('manual')}
            className={`btn-3d py-2 px-2 text-xs flex-col gap-0.5 ${
              mode === 'manual' ? 'btn-3d-soft' : 'btn-3d-ghost text-[var(--muted)]'
            }`}
          >
            <span>📋 內嵌完整趨勢快照</span>
            <span className="text-[10px] font-bold opacity-80">直接貼給 Gemini / GPT</span>
          </button>
        </div>

        {/* Giant Primary Copy CTA */}
        <button
          type="button"
          onClick={handleCopyPrompt}
          className={`btn-3d w-full py-3.5 text-sm ${copied ? 'btn-3d-green' : 'btn-3d-primary'}`}
        >
          {copied
            ? '✓ 已複製！打開 Gemini / ChatGPT 貼上送出'
            : `✨ 一鍵複製「${activeProtocolMeta.label}」提問給 AI`}
        </button>

        {/* Friendly Toggle Pills + Collapsible Prompt Preview */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setIncludePrev((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl border-2 text-[11px] font-extrabold cursor-pointer transition-colors ${
                includePrev
                  ? 'bg-[var(--secondary)] border-[var(--primary)]/50 text-[var(--secondary-fg)]'
                  : 'bg-[var(--bg)] border-[var(--border)] text-[var(--muted)]'
              }`}
            >
              📌 延續先前教練計畫 {includePrev ? '✓' : ''}
            </button>
            {mode === 'mcp' && (
              <button
                type="button"
                onClick={() => setWriteBack((v) => !v)}
                className={`px-2.5 py-1.5 rounded-xl border-2 text-[11px] font-extrabold cursor-pointer transition-colors ${
                  writeBack
                    ? 'bg-[var(--secondary)] border-[var(--primary)]/50 text-[var(--secondary-fg)]'
                    : 'bg-[var(--bg)] border-[var(--border)] text-[var(--muted)]'
                }`}
              >
                💾 分析完自動存筆記 {writeBack ? '✓' : ''}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            className="text-[11px] text-[var(--primary)] font-extrabold cursor-pointer"
          >
            {previewOpen
              ? '收起指令 ▲'
              : `檢視完整指令（${promptText.length} 字）▾`}
          </button>
        </div>

        {previewOpen && (
          <div className="space-y-1">
            <div className="text-[10px] font-bold text-[var(--muted)] px-1">
              🔒 已自動去識別化（不含 GPS 軌跡與個人識別資訊）
            </div>
            <pre className="p-3.5 rounded-2xl bg-[var(--bg)] border-2 border-[var(--border)] text-xs whitespace-pre-wrap font-mono leading-relaxed max-h-[280px] overflow-y-auto">
              {promptText}
            </pre>
          </div>
        )}
      </div>

      {/* Shared Cross-Model Review Timeline (Structured Summary + Action Items + Constraints) */}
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
            {bundle.reviews.slice(0, 6).map((r) => {
              const isExpanded = expandedReviewId === r.id;
              const isLong = r.summary.length > 110;
              return (
                <div key={r.id} className="cartoon-card p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-sm">
                      {r.date.slice(5)} · {r.title}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-[var(--secondary)] text-[var(--secondary-fg)] text-[11px] font-extrabold uppercase shrink-0">
                      {r.sourceAgent}
                    </span>
                  </div>

                  <p
                    className={`text-[13px] font-bold text-[var(--fg)]/85 leading-relaxed whitespace-pre-line ${
                      !isExpanded && isLong ? 'line-clamp-3' : ''
                    }`}
                  >
                    {r.summary}
                  </p>

                  {isLong && (
                    <button
                      type="button"
                      onClick={() => setExpandedReviewId(isExpanded ? null : r.id)}
                      className="text-[11px] font-extrabold text-[var(--primary)] cursor-pointer"
                    >
                      {isExpanded ? '收合全文 ▲' : '展開完整分析 ▾'}
                    </button>
                  )}

                  {r.actionItems.length > 0 && (
                    <ul className="space-y-1 pt-1 border-t border-[var(--border)]/60">
                      {(isExpanded ? r.actionItems : r.actionItems.slice(0, 2)).map((item, idx) => (
                        <li
                          key={idx}
                          className="text-xs font-bold text-[var(--fg)] flex items-start gap-1.5"
                        >
                          <span className="text-[var(--success)] font-black">✓</span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {r.activeConstraints.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {r.activeConstraints.map((c, idx) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning-lip)] text-[10px] font-extrabold"
                        >
                          📌 {c}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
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
