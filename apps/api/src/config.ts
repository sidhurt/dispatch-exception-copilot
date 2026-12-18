// Everything that changes between environments or experiments lives here, read from env vars.
import { fileURLToPath } from 'node:url';

// Load the repo's .env if there is one (values already set in the environment win).
try {
  process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
} catch {
  // No .env file: fine, use the environment and the defaults below.
}

export type ModelMode = 'live' | 'record' | 'replay' | 'stub' | 'baseline';

const modeFromEnv = (process.env.MODEL_MODE ?? 'baseline') as ModelMode;
if (!['live', 'record', 'replay', 'stub', 'baseline'].includes(modeFromEnv)) {
  throw new Error(`MODEL_MODE must be live, record, replay, stub or baseline (got "${modeFromEnv}").`);
}

if (process.env.NODE_ENV === 'production' && ['live', 'record'].includes(modeFromEnv) && !process.env.LIVE_KEY) {
  throw new Error('Refusing to start: live mode on a server needs LIVE_KEY, or anyone could spend your API budget.');
}

export const config = {
  port: Number(process.env.API_PORT ?? 4002),
  erpBaseUrl: process.env.ERP_BASE_URL ?? 'http://127.0.0.1:4001',

  /**
   * live   = call the Claude API
   * record = call it and save every response to evals/cassettes/<replayKey>.json
   * replay = answer from those saved responses (no API calls, no cost)
   * stub   = a fixed fake answer, for testing the plumbing without a model
   * baseline = hand-written rules, no AI: what the model has to beat, and what the free demo runs on
   */
  modelMode: modeFromEnv,
  /** Strong model for diagnosis (brief §5). */
  diagnosisModel: process.env.DIAGNOSIS_MODEL ?? 'claude-opus-5-5',
  effort: (process.env.MODEL_EFFORT ?? 'medium') as 'low' | 'medium' | 'high' | 'xhigh' | 'max',
  promptVersion: process.env.PROMPT_VERSION ?? 'v002',
  /** Folder for the copilot's database. Unset = in memory, gone on restart. */
  dbDir: process.env.COPILOT_DB_DIR || undefined,
  /** When set, opening a case in live or record mode needs this in the X-Live-Key header. */
  liveKey: process.env.LIVE_KEY || undefined,
  maxTurns: Number(process.env.AGENT_MAX_TURNS ?? 10),
};

/** USD per million tokens. Source: Anthropic pricing, 2026-12. Used for cost per case. */
export const PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  // Haiku's published prices are "from": very long prompts cost more. Cases here are far below that.
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};
