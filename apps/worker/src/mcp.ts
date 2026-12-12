import type { AgentSource, ExpertProtocolId, Nof1Experiment } from '@venu4/shared';
import type { GoogleDriveVault } from './drive.js';
import type { GarminPersonalApiClient } from './garmin.js';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MCP_TOOLS = [
  // READ TOOLS
  {
    name: 'get_today_briefing',
    description:
      'Read today readiness light, corrected HRV x RHR 4-quadrant, 60d ln(rMSSD) SWC band, clinical red flags, dual-track load, and today Hooper check-in.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_trends',
    description:
      'Read multi-day time series (14..180 days) including ln(rMSSD)/RHR/CV%, Track A sRPE-TL Uncoupled ACWR, Track B aerobic hrTSS PMC, sleep debt, and body EWMA/NEAT.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Number of days (default 30, max 180)' },
      },
    },
  },
  {
    name: 'get_lag_correlations',
    description:
      'Read T+1 behavioral lag association matrix with sample size N thresholds, IQR, and co-occurrence confounding warnings.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_consult_logs',
    description:
      'Read shared cross-model AI consultant reviews, active constraints, and N-of-1 experiments written by GPT, Gemini, or Meta Muse.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max reviews to return (default 5)' },
      },
    },
  },
  {
    name: 'sync_garmin_now',
    description: 'Trigger an immediate read-only pull from Garmin Connect Personal API into Google Drive.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Lookback days to sync (default 3, max 30)' },
      },
    },
  },
  // CONTROLLED WRITE TOOLS (Garmin raw biometrics are strictly immutable; zero delete tools)
  {
    name: 'log_daily_checkin',
    description:
      'Log or field-merge daily Hooper Index (1=best..7=worst) and explicitly dated behavior tags (T-1 last-night retro or T today). Never alters raw Garmin biometrics.',
    inputSchema: {
      type: 'object',
      required: ['morningDate'],
      properties: {
        morningDate: { type: 'string', description: 'YYYY-MM-DD morning wake date' },
        sleep: { type: 'number', minimum: 1, maximum: 7 },
        stress: { type: 'number', minimum: 1, maximum: 7 },
        fatigue: { type: 'number', minimum: 1, maximum: 7 },
        doms: { type: 'number', minimum: 1, maximum: 7 },
        note: { type: 'string' },
        behaviors: {
          type: 'array',
          items: {
            type: 'object',
            required: ['behaviorDate', 'tag'],
            properties: {
              behaviorDate: { type: 'string' },
              tag: { type: 'string' },
              dose: { type: 'string' },
              note: { type: 'string' },
            },
          },
        },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
  },
  {
    name: 'log_workout_context',
    description:
      'Attach full 0-10 Foster sRPE and optional joint pain flag to a specific workout activity.',
    inputSchema: {
      type: 'object',
      required: ['activityId', 'date', 'durationMinutes', 'srpe', 'modality'],
      properties: {
        activityId: { type: 'string' },
        date: { type: 'string' },
        durationMinutes: { type: 'number' },
        srpe: { type: 'number', minimum: 0, maximum: 10 },
        modality: { type: 'string', enum: ['strength', 'aerobic', 'mixed'] },
        painLocation: { type: 'string' },
        painSeverity: { type: 'number', minimum: 0, maximum: 10 },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
  },
  {
    name: 'log_health_event',
    description:
      'Mark an illness, injury, travel/jetlag, medication, or vaccine period with baselineExcluded=true to protect the 60-day SWC baseline.',
    inputSchema: {
      type: 'object',
      required: ['eventType', 'startDate', 'endDate'],
      properties: {
        eventType: { type: 'string', enum: ['illness', 'injury', 'travel_jetlag', 'medication', 'vaccine'] },
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        baselineExcluded: { type: 'boolean' },
        note: { type: 'string' },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
  },
  {
    name: 'log_body_and_nutrition_pulse',
    description: 'Log low-friction weekly waist (cm), protein adherence, hydration, or creatine status.',
    inputSchema: {
      type: 'object',
      required: ['date'],
      properties: {
        date: { type: 'string' },
        waistCm: { type: 'number' },
        bodyFatPct: { type: 'number' },
        proteinHit: { type: 'boolean' },
        hydrationOk: { type: 'boolean' },
        creatineActive: { type: 'boolean' },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
  },
  {
    name: 'save_ai_review',
    description:
      'Save a structured expert review and active constraints to shared cross-model memory in Google Drive.',
    inputSchema: {
      type: 'object',
      required: ['date', 'protocol', 'title', 'summary'],
      properties: {
        date: { type: 'string' },
        protocol: { type: 'string', enum: ['daily', 'stress', 'pmc', 'experiment', 'longitudinal'] },
        title: { type: 'string' },
        summary: { type: 'string' },
        actionItems: { type: 'array', items: { type: 'string' } },
        activeConstraints: { type: 'array', items: { type: 'string' } },
        redFlags: { type: 'array', items: { type: 'string' } },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse'] },
      },
    },
  },
  {
    name: 'manage_experiment',
    description:
      'Create a 14-day N-of-1 single-variable experiment (strictly Tier-1 primaryMetric), log daily adherence, or mark complete.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'log_adherence', 'complete'] },
        experimentId: { type: 'string' },
        title: { type: 'string' },
        hypothesis: { type: 'string' },
        startDate: { type: 'string' },
        durationDays: { type: 'number' },
        primaryMetric: {
          type: 'string',
          enum: ['ln_rmssd', 'resting_hr', 'sleep_tst', 'mid_sleep_sd', 'night_stress'],
        },
        adherenceDate: { type: 'string' },
        adhered: { type: 'string', enum: ['yes', 'no', 'partial'] },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
  },
  {
    name: 'update_physiology_profile',
    description: 'Update personal calibration settings (HRmax, LTHR, sleep target, body phase, custom tags).',
    inputSchema: {
      type: 'object',
      properties: {
        hrMax: { type: 'number' },
        lthr: { type: 'number' },
        sleepTargetMinutes: { type: 'number' },
        dailyNeatStepGoal: { type: 'number' },
        bodyGoalPhase: { type: 'string', enum: ['cut', 'maintain', 'bulk'] },
        sourceAgent: { type: 'string', enum: ['gpt', 'gemini', 'muse', 'web_ui'] },
      },
    },
  },
] as const;

export async function handleMcpJsonRpc(
  reqBody: JsonRpcRequest,
  vault: GoogleDriveVault,
  garminClient: GarminPersonalApiClient | null
): Promise<Record<string, unknown>> {
  const id = reqBody.id ?? null;

  if (reqBody.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: 'venu4-health-lab-mcp',
          version: '0.1.0',
        },
      },
    };
  }

  if (reqBody.method === 'notifications/initialized' || reqBody.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (reqBody.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (reqBody.method === 'tools/call') {
    const name = String(reqBody.params?.name ?? '');
    const args = (reqBody.params?.arguments ?? {}) as Record<string, unknown>;
    const sourceAgent = (args.sourceAgent as AgentSource | undefined) ?? 'gpt';

    try {
      let payload: unknown;

      if (name === 'get_today_briefing') {
        const b = await vault.computeDashboardBundle();
        const latestRec = b.records[b.records.length - 1]!;
        const latestHrv = b.hrvSeries[b.hrvSeries.length - 1]!;
        const latestSrpe = b.srpeTrack[b.srpeTrack.length - 1]!;
        const latestPmc = b.pmcTrack[b.pmcTrack.length - 1]!;
        payload = {
          date: latestRec.date,
          readiness: b.readiness,
          hrv: latestHrv,
          sleep: b.sleep,
          loadTrackA_sRPE: latestSrpe,
          loadTrackB_aerobicPMC: latestPmc,
          aerobicZones: b.zones,
          body: b.body,
          hooper: latestRec.hooper ?? null,
          behaviors: latestRec.behaviors,
          activeExperiments: b.experiments.filter((e) => e.status === 'active'),
        };
      } else if (name === 'get_trends') {
        const days = Math.max(7, Math.min(180, Number(args.days ?? 30)));
        const b = await vault.computeDashboardBundle();
        payload = {
          days,
          hrvSeries: b.hrvSeries.slice(-days),
          srpeTrack: b.srpeTrack.slice(-days),
          pmcTrack: b.pmcTrack.slice(-days),
          aerobicZones: b.zones,
          sleep: b.sleep,
          body: b.body,
        };
      } else if (name === 'get_lag_correlations') {
        const b = await vault.computeDashboardBundle();
        payload = { lagImpacts: b.attribution };
      } else if (name === 'list_consult_logs') {
        const limit = Math.max(1, Math.min(20, Number(args.limit ?? 5)));
        const b = await vault.computeDashboardBundle();
        payload = {
          reviews: b.reviews.slice(0, limit),
          activeExperiments: b.experiments.filter((e) => e.status === 'active'),
        };
      } else if (name === 'sync_garmin_now') {
        const days = Math.max(1, Math.min(30, Number(args.days ?? 3)));
        if (!garminClient) {
          payload = {
            synced: false,
            mode: 'demo',
            message: '尚未設定 GARMIN_PERSONAL_API_KEY，目前回傳示範資料集。',
          };
        } else {
          const end = new Date().toISOString().slice(0, 10);
          const startDt = new Date();
          startDt.setUTCDate(startDt.getUTCDate() - (days - 1));
          const start = startDt.toISOString().slice(0, 10);
          const fetched = await garminClient.fetchRange(start, end);
          const count = await vault.upsertGarminMetrics(fetched);
          payload = { synced: true, range: `${start}..${end}`, recordsUpdated: count };
        }
      } else if (name === 'log_daily_checkin') {
        const res = await vault.writeDailyCheckin({
          morningDate: String(args.morningDate),
          hooper: {
            sleep: args.sleep !== undefined ? Number(args.sleep) : undefined,
            stress: args.stress !== undefined ? Number(args.stress) : undefined,
            fatigue: args.fatigue !== undefined ? Number(args.fatigue) : undefined,
            doms: args.doms !== undefined ? Number(args.doms) : undefined,
            note: args.note !== undefined ? String(args.note) : undefined,
          },
          behaviors: Array.isArray(args.behaviors)
            ? (args.behaviors as Array<{ behaviorDate: string; tag: string; dose?: string; note?: string }>)
            : undefined,
          writtenBy: sourceAgent,
        });
        payload = { saved: true, hooper: res.record.hooper, auditId: res.audit.id };
      } else if (name === 'log_workout_context') {
        const audit = await vault.writeWorkoutContext({
          activityId: String(args.activityId),
          date: String(args.date),
          durationMinutes: Number(args.durationMinutes),
          srpe: Number(args.srpe),
          modality: args.modality as 'strength' | 'aerobic' | 'mixed',
          painFlag:
            args.painLocation && args.painSeverity !== undefined
              ? { location: String(args.painLocation), severity: Number(args.painSeverity) }
              : undefined,
          writtenBy: sourceAgent,
        });
        payload = { saved: true, auditId: audit.id };
      } else if (name === 'log_health_event') {
        const res = await vault.writeHealthEvent({
          eventType: args.eventType as 'illness' | 'injury' | 'travel_jetlag' | 'medication' | 'vaccine',
          startDate: String(args.startDate),
          endDate: String(args.endDate),
          baselineExcluded: args.baselineExcluded !== false,
          note: args.note ? String(args.note) : undefined,
          writtenBy: sourceAgent,
        });
        payload = { saved: true, event: res.event, auditId: res.audit.id };
      } else if (name === 'log_body_and_nutrition_pulse') {
        const audit = await vault.writeBodyPulse({
          date: String(args.date),
          waistCm: args.waistCm !== undefined ? Number(args.waistCm) : undefined,
          bodyFatPct: args.bodyFatPct !== undefined ? Number(args.bodyFatPct) : undefined,
          proteinHit: args.proteinHit !== undefined ? Boolean(args.proteinHit) : undefined,
          hydrationOk: args.hydrationOk !== undefined ? Boolean(args.hydrationOk) : undefined,
          creatineActive: args.creatineActive !== undefined ? Boolean(args.creatineActive) : undefined,
          writtenBy: sourceAgent,
        });
        payload = { saved: true, auditId: audit.id };
      } else if (name === 'save_ai_review') {
        const rev = await vault.saveAiReview({
          date: String(args.date),
          protocol: args.protocol as ExpertProtocolId,
          sourceAgent,
          title: String(args.title),
          summary: String(args.summary),
          actionItems: Array.isArray(args.actionItems) ? args.actionItems.map(String) : [],
          activeConstraints: Array.isArray(args.activeConstraints)
            ? args.activeConstraints.map(String)
            : [],
          redFlags: Array.isArray(args.redFlags) ? args.redFlags.map(String) : [],
        });
        payload = { saved: true, review: rev };
      } else if (name === 'manage_experiment') {
        const exp = await vault.manageExperiment({
          action: args.action as 'create' | 'log_adherence' | 'complete',
          experimentId: args.experimentId ? String(args.experimentId) : undefined,
          title: args.title ? String(args.title) : undefined,
          hypothesis: args.hypothesis ? String(args.hypothesis) : undefined,
          startDate: args.startDate ? String(args.startDate) : undefined,
          durationDays: args.durationDays ? Number(args.durationDays) : undefined,
          primaryMetric: args.primaryMetric as Nof1Experiment['primaryMetric'] | undefined,
          adherenceDate: args.adherenceDate ? String(args.adherenceDate) : undefined,
          adhered: args.adhered as 'yes' | 'no' | 'partial' | undefined,
          writtenBy: sourceAgent,
        });
        payload = { saved: true, experiment: exp };
      } else if (name === 'update_physiology_profile') {
        const prof = await vault.updateProfile(
          {
            hrMax: args.hrMax !== undefined ? Number(args.hrMax) : undefined,
            lthr: args.lthr !== undefined ? Number(args.lthr) : undefined,
            sleepTargetMinutes:
              args.sleepTargetMinutes !== undefined ? Number(args.sleepTargetMinutes) : undefined,
            dailyNeatStepGoal:
              args.dailyNeatStepGoal !== undefined ? Number(args.dailyNeatStepGoal) : undefined,
            bodyGoalPhase: args.bodyGoalPhase as 'cut' | 'maintain' | 'bulk' | undefined,
          },
          sourceAgent
        );
        payload = { saved: true, profile: prof };
      } else {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown MCP tool: ${name}` },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Unsupported method: ${reqBody.method}` },
  };
}
