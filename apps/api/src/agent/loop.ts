// The agent loop: diagnose → propose (brief §3). The model reads facts and ends by calling
// submit_resolution. It never writes to the ERP. Every step is reported through `log`
// so the case trace shows exactly what happened, what it cost and how long it took.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Anthropic from '@anthropic-ai/sdk';
import { ResolutionSchema, validateResolution, type ContextPack, type Resolution } from '@dec/contracts';
import type { ErpClient } from '../erp/client';
import { costOf } from '../telemetry/cost';
import { readToolDefinitions, runReadTool, toInputSchema } from '../tools/readTools';
import type { Model } from './model';

export type AgentStep =
  | {
      kind: 'model_call';
      turn: number;
      model: string;
      stopReason: string | null;
      latencyMs: number;
      usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
      costUsd: number | null;
    }
  | { kind: 'tool_call'; turn: number; tool: string; input: unknown; ok: boolean; latencyMs: number; result: unknown }
  | { kind: 'resolution_rejected'; turn: number; problems: string[] }
  | { kind: 'nudge'; turn: number; reason: string };

export type AgentResult =
  | { status: 'resolved'; resolution: Resolution; outsideRole: boolean; turns: number }
  | { status: 'failed'; reason: string; turns: number };

const promptsDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../prompts');

export function loadSystemPrompt(version: string): string {
  return readFileSync(join(promptsDir, version, 'system.md'), 'utf8');
}

export const SUBMIT_RESOLUTION: Anthropic.Beta.BetaTool = {
  name: 'submit_resolution',
  description:
    'Give your diagnosis and propose exactly one action. This creates a proposal for a human to approve; it does not change anything. Call it exactly once, at the end.',
  input_schema: toInputSchema(ResolutionSchema),
};

const MAX_BAD_RESOLUTIONS = 2;
const MAX_NUDGES = 2;

export async function runAgent(opts: {
  model: Model;
  erp: ErpClient;
  pack: ContextPack;
  promptVersion: string;
  maxTurns: number;
  log: (step: AgentStep) => Promise<void> | void;
}): Promise<AgentResult> {
  const { model, erp, pack, log } = opts;
  const role = pack.case.actingRole;

  // Tools and system prompt never change between cases, so they're cached (one breakpoint
  // on the system block caches tools + system). Everything case-specific goes in the messages.
  const tools = [...readToolDefinitions(), SUBMIT_RESOLUTION];
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: 'text', text: loadSystemPrompt(opts.promptVersion), cache_control: { type: 'ephemeral' } },
  ];
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: 'user',
      content: `A case has been opened. Here is the context pack:\n\n${JSON.stringify(pack, null, 2)}\n\nDiagnose it and finish with submit_resolution.`,
    },
  ];

  let badResolutions = 0;
  let nudges = 0;

  for (let turn = 1; turn <= opts.maxTurns; turn++) {
    const started = Date.now();
    const response = await model.call({ system, tools, messages });
    const usage = {
      input: response.usage.input_tokens,
      output: response.usage.output_tokens,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
      cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
    };
    await log({
      kind: 'model_call',
      turn,
      model: response.model,
      stopReason: response.stop_reason,
      latencyMs: Date.now() - started,
      usage,
      costUsd: costOf(response.model, usage),
    });

    if (response.stop_reason === 'refusal') return { status: 'failed', reason: 'The model declined this case.', turns: turn };
    if (response.stop_reason === 'max_tokens') return { status: 'failed', reason: 'The model ran out of output space.', turns: turn };

    messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
    const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');

    if (calls.length === 0) {
      if (++nudges > MAX_NUDGES) return { status: 'failed', reason: 'The model never called submit_resolution.', turns: turn };
      await log({ kind: 'nudge', turn, reason: 'Answered without calling submit_resolution.' });
      messages.push({ role: 'user', content: 'Finish by calling submit_resolution with your diagnosis and one proposed action.' });
      continue;
    }

    // A valid submit_resolution ends the case, even if other tools were called alongside it.
    const submit = calls.find((c) => c.name === 'submit_resolution');
    let submitProblems: string[] = [];
    if (submit) {
      const checked = validateResolution(submit.input);
      if (checked.ok) {
        const outsideRole = !pack.allowedActions.includes(checked.resolution.proposal.action);
        return { status: 'resolved', resolution: checked.resolution, outsideRole, turns: turn };
      }
      submitProblems = checked.problems;
      await log({ kind: 'resolution_rejected', turn, problems: submitProblems });
      if (++badResolutions > MAX_BAD_RESOLUTIONS) {
        return { status: 'failed', reason: `submit_resolution was invalid ${badResolutions} times.`, turns: turn };
      }
    }

    // Answer every tool call in one message (the API expects all results together).
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      if (call.name === 'submit_resolution') {
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          is_error: true,
          content: `Not accepted:\n${submitProblems.join('\n')}\nFix these and call submit_resolution again.`,
        });
        continue;
      }
      const started = Date.now();
      try {
        const result = await runReadTool(erp, call.name, call.input, role);
        await log({ kind: 'tool_call', turn, tool: call.name, input: call.input, ok: true, latencyMs: Date.now() - started, result });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(result) });
      } catch (e) {
        const message = (e as Error).message;
        await log({ kind: 'tool_call', turn, tool: call.name, input: call.input, ok: false, latencyMs: Date.now() - started, result: message });
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: message });
      }
    }
    messages.push({ role: 'user', content: results });
  }

  return { status: 'failed', reason: `No resolution within ${opts.maxTurns} turns.`, turns: opts.maxTurns };
}
