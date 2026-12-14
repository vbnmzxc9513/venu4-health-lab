import type { HealthEvent, PhysiologyProfile } from '@venu4/shared';
import type { DashboardBundle } from '../api';
import { LogbookView } from './LogbookView';

interface Props {
  open: boolean;
  onClose: () => void;
  bundle: DashboardBundle;
  onUpdateProfile: (patch: Partial<PhysiologyProfile>) => Promise<void>;
  onServerReconnected: () => void;
  onLogHealthEvent: (event: Omit<HealthEvent, 'id' | 'updatedAt' | 'writtenBy'>) => Promise<void>;
  onRetroSaveCheckin: (params: {
    morningDate: string;
    hooper: { sleep: number; stress: number; fatigue: number; doms: number };
    behaviorDate: string;
    tags: string[];
    expectedVersion?: number;
  }) => Promise<void>;
  onMarkUnworn: (date: string) => Promise<void>;
}

export function SettingsDrawer(props: Props) {
  const { open, onClose, ...logbookProps } = props;
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[2px] flex justify-end"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl h-full overflow-y-auto bg-[var(--bg)] border-l-[3px] border-[var(--ink)] p-4 sm:p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 bg-[var(--bg)]/95 backdrop-blur border-b-2 border-[var(--border)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xl">⚙️</span>
            <h2 className="text-lg font-black">設定、連線與歷史月曆</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-3d btn-3d-ghost px-3.5 py-1.5 text-xs"
          >
            完成 ✕
          </button>
        </div>

        <LogbookView {...logbookProps} />
      </div>
    </div>
  );
}
