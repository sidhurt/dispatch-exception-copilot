// Who is using the copilot. Demo users with fixed roles.
// The role always comes from this list, never from the request. But the X-User header itself is
// trusted as it stands: there is no login. Real sign-in is deferred (docs/RUNBOOK.md, "Known limits").
import type { User } from '@dec/contracts';

export const USERS: readonly User[] = [
  { userId: 'a.khan', role: 'dispatcher' },
  { userId: 'd.jones', role: 'dispatcher' },
  { userId: 's.patel', role: 'supervisor' },
  { userId: 'm.osei', role: 'supervisor' },
];

export const findUser = (userId: unknown): User | null => USERS.find((u) => u.userId === userId) ?? null;
