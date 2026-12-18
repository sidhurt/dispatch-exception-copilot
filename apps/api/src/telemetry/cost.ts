// What one model call cost, from the token counts the API reports.
import { PRICING } from '../config';

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** Cost in USD, or null when the model isn't in the price list (e.g. a fake model in tests). */
export function costOf(model: string, u: Usage): number | null {
  const p = PRICING[model];
  if (!p) return null;
  const usd = (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
