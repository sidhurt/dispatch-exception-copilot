// Start the copilot API. Needs the mock ERP running (npm run erp).
import { buildApi } from './app';
import { modelFor } from './agent/model';
import { config } from './config';
import { createDb } from './db/client';
import { createErpClient } from './erp/client';
import { recoverInterrupted } from './proposals';

const { db } = await createDb(config.dbDir);
if (config.dbDir) await recoverInterrupted(db);
const app = buildApi(
  {
    db,
    erp: createErpClient(config.erpBaseUrl),
    modelFor: (replayKey) => modelFor(config.modelMode, replayKey),
    modelMode: config.modelMode,
    promptVersion: config.promptVersion,
    maxTurns: config.maxTurns,
    liveKey: config.liveKey,
  },
  { logger: true },
);
await app.listen({ port: config.port, host: '0.0.0.0' });
app.log.info(`Copilot API: model mode ${config.modelMode}, prompt ${config.promptVersion}, ERP at ${config.erpBaseUrl}`);
