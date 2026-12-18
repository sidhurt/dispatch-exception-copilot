// How the agent loop talks to a model. One interface, four implementations:
// live (Claude API), record (live + save responses), replay (saved responses, no API calls),
// stub (a fixed answer, for testing plumbing). Tests can also script responses directly.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { config, type ModelMode } from '../config';
import { BaselineModel } from './baseline';

export type ModelRequest = {
  system: Anthropic.Beta.BetaTextBlockParam[];
  tools: Anthropic.Beta.BetaTool[];
  messages: Anthropic.Beta.BetaMessageParam[];
};

export interface Model {
  readonly id: string;
  call(request: ModelRequest): Promise<Anthropic.Beta.BetaMessage>;
}

// ---------- live ----------

export class ClaudeModel implements Model {
  private client = new Anthropic();
  constructor(
    readonly id: string,
    private effort: typeof config.effort,
  ) {}

  call({ system, tools, messages }: ModelRequest) {
    return this.client.beta.messages.create({
      model: this.id,
      max_tokens: 16000,
      system,
      tools,
      messages,
      // Thinking is always on for this model; effort sets how hard it thinks.
      output_config: { effort: this.effort },
      // If the model declines for safety reasons, the API retries on a suitable model in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  }
}

// ---------- record / replay ----------

const cassetteDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../evals/cassettes');
const cassettePath = (key: string) => {
  if (!/^[\w.-]+$/.test(key)) throw new Error(`Bad replay key "${key}".`);
  return join(cassetteDir, `${key}.json`);
};

/** Calls the real model and saves each response, in order, under the replay key. */
export class RecordingModel implements Model {
  private responses: Anthropic.Beta.BetaMessage[] = [];
  constructor(
    private inner: Model,
    private replayKey: string,
  ) {}
  get id() {
    return this.inner.id;
  }
  async call(request: ModelRequest) {
    const response = await this.inner.call(request);
    this.responses.push(response);
    mkdirSync(cassetteDir, { recursive: true });
    writeFileSync(cassettePath(this.replayKey), JSON.stringify(this.responses, null, 2));
    return response;
  }
}

/** Plays back saved responses in order. No network, no cost. */
export class ReplayModel implements Model {
  private responses: Anthropic.Beta.BetaMessage[];
  private next = 0;
  constructor(replayKey: string) {
    const path = cassettePath(replayKey);
    if (!existsSync(path)) throw new Error(`No recording for "${replayKey}". Run it once with MODEL_MODE=record.`);
    this.responses = JSON.parse(readFileSync(path, 'utf8'));
  }
  get id() {
    return this.responses[0]?.model ?? 'replay';
  }
  async call() {
    const response = this.responses[this.next++];
    if (!response) throw new Error('The recording has no more responses: the conversation went differently this time.');
    return response;
  }
}

// ---------- scripted (tests) and stub ----------

/** A fake model message, shaped like the API's. */
export function fakeMessage(
  content: Anthropic.Beta.BetaContentBlock[],
  stop_reason: Anthropic.Beta.BetaMessage['stop_reason'] = 'tool_use',
  usage: Partial<Anthropic.Beta.BetaUsage> = {},
): Anthropic.Beta.BetaMessage {
  return {
    id: `msg_fake_${Math.random().toString(36).slice(2, 10)}`,
    type: 'message',
    role: 'assistant',
    model: 'fake-model',
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage },
  } as unknown as Anthropic.Beta.BetaMessage;
}

export const toolUse = (name: string, input: unknown, id = `toolu_${Math.random().toString(36).slice(2, 10)}`) =>
  ({ type: 'tool_use', id, name, input }) as unknown as Anthropic.Beta.BetaContentBlock;

/** Returns the given responses in order, and remembers every request it saw. */
export class ScriptedModel implements Model {
  readonly id = 'fake-model';
  readonly requests: ModelRequest[] = [];
  private next = 0;
  constructor(private responses: Anthropic.Beta.BetaMessage[]) {}
  async call(request: ModelRequest) {
    this.requests.push(structuredClone(request));
    const response = this.responses[this.next++];
    if (!response) throw new Error('ScriptedModel ran out of responses.');
    return response;
  }
}

/** Always says "not stuck, no action". Only for checking the plumbing end to end. */
export class StubModel implements Model {
  readonly id = 'stub';
  async call() {
    return fakeMessage([
      toolUse('submit_resolution', {
        diagnosis: {
          code: 'NOT_STUCK',
          summary: 'Stub model: no real diagnosis was made.',
          evidence: [{ source: 'stub', observation: 'MODEL_MODE=stub always gives this answer.' }],
        },
        proposal: { action: 'no_action', args: { reason: 'Stub model.' }, rationale: 'Stub model.' },
      }),
    ]);
  }
}

export function modelFor(mode: ModelMode, replayKey?: string): Model {
  switch (mode) {
    case 'live':
      return new ClaudeModel(config.diagnosisModel, config.effort);
    case 'record':
      if (!replayKey) throw new Error('MODEL_MODE=record needs a replayKey on the case.');
      return new RecordingModel(new ClaudeModel(config.diagnosisModel, config.effort), replayKey);
    case 'replay':
      if (!replayKey) throw new Error('MODEL_MODE=replay needs a replayKey on the case.');
      return new ReplayModel(replayKey);
    case 'stub':
      return new StubModel();
    case 'baseline':
      return new BaselineModel();
  }
}
