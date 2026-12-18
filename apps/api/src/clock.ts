// The plant's calendar. Kestrel Cement is fictional and its data is dated October 2026, so by default
// both services live on that day. BUSINESS_DATE=real uses the actual date.
// The time of day runs from 10:00 to 22:00 UTC (real UTC time, halved) so that "now" is always
// after the fixtures' morning timestamps, only moves forward, and is the same in both processes.
const DAY_MS = 24 * 60 * 60 * 1000;

export function now(): Date {
  const real = new Date();
  const day = process.env.BUSINESS_DATE || '2026-10-06';
  if (day === 'real') return real;
  return new Date(Date.parse(`${day}T10:00:00Z`) + (real.getTime() % DAY_MS) / 2);
}

export const today = () => now().toISOString().slice(0, 10);
