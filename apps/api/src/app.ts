// The copilot's HTTP API, for the operator console and the eval runner.
//   GET  /users                      the demo users
//   POST /cases                      open a case and run the agent (answers when the agent is done)
//   GET  /cases, /cases/:id          recent cases; one case with its proposal and full trace
//   POST /proposals/:id/approve      approve and carry out
//   POST /proposals/:id/reject       { note }
//   POST /proposals/:id/check-again  for an UNKNOWN outcome
// Everything except /health and /users needs an X-User header naming a known user.
import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyRequest } from 'fastify';
import { CaseSubjectSchema, type User } from '@dec/contracts';
import { z } from 'zod';
import type { Model } from './agent/model';
import { caseNoFrom, caseNoOfProposal, getCase, listCases, openCase } from './cases';
import { SubjectNotFoundError } from './context/assemble';
import type { Db } from './db/client';
import { ErpRequestError, type ErpClient } from './erp/client';
import { findUser, USERS } from './policy/users';
import { approve, checkAgain, DecisionError, reject } from './proposals';

export type ApiDeps = {
  db: Db;
  erp: ErpClient;
  /** Picks the model for a case. replayKey selects a recording in record/replay mode. */
  modelFor: (replayKey?: string) => Model;
  modelMode: string;
  promptVersion: string;
  maxTurns: number;
  /** If set, opening a case needs this key while the mode costs money (live, record). */
  liveKey?: string;
  /** Wait between ERP attempts; tests set it to 0. */
  pauseMs?: number;
};

// No reportedBy or actingRole here: both come from the user, so nobody can claim a role.
const OpenCaseRequest = z
  .object({
    subject: CaseSubjectSchema,
    symptom: z.string().min(1).max(2000),
    replayKey: z.string().regex(/^[\w.-]+$/).optional(),
  })
  .strict();
const RejectRequest = z.object({ note: z.string().trim().min(1).max(600) }).strict();

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  throw new HttpError(400, 'VALIDATION_FAILED', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
}

function userOf(req: FastifyRequest): User {
  const user = findUser(req.headers['x-user']);
  if (!user) throw new HttpError(401, 'UNKNOWN_USER', 'Send an X-User header naming a known user.');
  return user;
}

const sameKey = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function buildApi(deps: ApiDeps, opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false });
  const costsMoney = ['live', 'record'].includes(deps.modelMode);

  app.setErrorHandler((e, req, reply) => {
    const send = (status: number, code: string) => reply.code(status).send({ error: { code, message: (e as Error).message } });
    if (e instanceof HttpError || e instanceof DecisionError) return send(e.status, e.code);
    if (e instanceof SubjectNotFoundError) return send(404, 'SUBJECT_NOT_FOUND');
    if (e instanceof ErpRequestError) return send(502, 'ERP_ERROR');
    const status = (e as { statusCode?: number }).statusCode;
    if (status && status < 500) return send(status, 'VALIDATION_FAILED');
    req.log.error(e);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong in the copilot. See its log.' } });
  });

  app.get('/health', async () => ({
    ok: true,
    modelMode: deps.modelMode,
    promptVersion: deps.promptVersion,
    needsKey: costsMoney && Boolean(deps.liveKey),
  }));

  app.get('/users', async () => ({ value: USERS }));

  app.post('/cases', async (req) => {
    const user = userOf(req);
    if (costsMoney && deps.liveKey && !sameKey(String(req.headers['x-live-key'] ?? ''), deps.liveKey)) {
      throw new HttpError(401, 'KEY_REQUIRED', 'Live mode calls a paid model, so it needs the access key.');
    }
    const { replayKey, ...body } = parse(OpenCaseRequest, req.body);
    const input = { ...body, reportedBy: user.userId, actingRole: user.role };
    let model: Model;
    try {
      model = deps.modelFor(replayKey);
    } catch (e) {
      throw new HttpError(409, 'NO_MODEL', (e as Error).message); // e.g. replay mode without a recording
    }
    return openCase({ ...deps, model, input });
  });

  app.get('/cases', async (req) => ({ value: await listCases(deps.db, userOf(req).role) }));

  const caseFor = async (user: User, caseNo: number | null) => {
    const found = caseNo === null ? null : await getCase(deps.db, caseNo);
    // A supervisor's case holds credit amounts. To a dispatcher it doesn't exist.
    if (!found || (user.role === 'dispatcher' && found.actingRole !== 'dispatcher')) {
      throw new HttpError(404, 'NOT_FOUND', 'No such case.');
    }
    return found;
  };
  app.get('/cases/:id', async (req) => caseFor(userOf(req), caseNoFrom((req.params as { id: string }).id)));

  const decide = (path: string, run: (id: string, user: User, body: unknown) => Promise<void>) =>
    app.post(`/proposals/:id/${path}`, async (req) => {
      const user = userOf(req);
      const { id } = req.params as { id: string };
      await caseFor(user, await caseNoOfProposal(deps.db, id));
      await run(id, user, req.body);
      return caseFor(user, await caseNoOfProposal(deps.db, id));
    });
  decide('approve', (id, user) => approve(deps, id, user));
  decide('reject', (id, user, body) => reject(deps, id, user, parse(RejectRequest, body).note));
  decide('check-again', (id, user) => checkAgain(deps, id, user));

  return app;
}
