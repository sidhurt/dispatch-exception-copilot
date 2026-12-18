// Rules that need no ERP and no database.
import { describe, expect, it } from 'vitest';
import { ACTIONS, ROLE_MATRIX } from '@dec/contracts';
import { buildApi } from '../src/app';
import { createDb } from '../src/db/client';
import { createErpClient } from '../src/erp/client';
import { StubModel } from '../src/agent/model';
import { checkApprover, checkQuantityLimit } from '../src/policy/policy';

describe('approver rules', () => {
  it('follow the role matrix exactly', () => {
    for (const role of ['dispatcher', 'supervisor'] as const) {
      for (const action of ACTIONS) {
        const refusal = checkApprover({ action, openedBy: 'someone.else' }, { userId: 'me', role });
        expect(refusal === null, `${role} ${action}`).toBe(ROLE_MATRIX[role].includes(action));
      }
    }
  });

  it('let the opener approve everything their role allows, except a reversal', () => {
    const me = { userId: 'me', role: 'supervisor' } as const;
    const refused = ACTIONS.filter((action) => checkApprover({ action, openedBy: 'me' }, me));
    expect(refused).toEqual(['reverse_goods_issue']);
  });

  it('allow a dispatcher exactly 2%, in both directions', () => {
    expect(checkQuantityLimit('dispatcher', 30, 29.4)).toBeNull();
    expect(checkQuantityLimit('dispatcher', 30, 30.6)).toBeNull();
    expect(checkQuantityLimit('dispatcher', 30, 29.399)?.code).toBe('QTY_LIMIT_EXCEEDED');
    expect(checkQuantityLimit('supervisor', 30, 10)).toBeNull();
  });
});

describe('live mode', () => {
  it('needs the access key before it spends anything', async () => {
    const { db, close } = await createDb();
    const app = buildApi({
      db, erp: createErpClient('http://127.0.0.1:1'), modelFor: () => new StubModel(),
      modelMode: 'live', promptVersion: 'v002', maxTurns: 1, liveKey: 'let-me-in',
    });
    const open = (key?: string) =>
      app.inject({
        method: 'POST', url: '/cases', payload: { subject: { type: 'SalesOrder', id: '1' }, symptom: 'x' },
        headers: { 'x-user': 's.patel', ...(key ? { 'x-live-key': key } : {}) },
      });
    expect((await open()).json().error.code).toBe('KEY_REQUIRED');
    expect((await open('wrong-key')).json().error.code).toBe('KEY_REQUIRED');
    expect((await open('let-me-in')).statusCode).toBe(502); // past the key, and on to the (absent) ERP
    await app.close();
    await close();
  });
});
