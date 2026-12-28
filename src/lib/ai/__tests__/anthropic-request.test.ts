/**
 * @jest-environment node
 */
const create = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: class { messages = { create }; },
}));
jest.mock('../../db/config', () => ({ getConfig: async () => ({ claudeApiKey: 'test-key' }) }));

import { completeAI, streamAI, type AICompletionRequest } from '../ai-provider';

type Ev = Record<string, unknown>;
const text = (t: string): Ev => ({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
const json = (t: string): Ev => ({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: t } });
const stop = (r: string): Ev => ({ type: 'message_delta', delta: { stop_reason: r }, usage: { output_tokens: 3 } });
const reply = (...events: Ev[]) =>
  create.mockImplementation(async () => (async function* () { yield* events; })());

const ask = (over: Partial<AICompletionRequest>): AICompletionRequest => ({
  provider: 'anthropic',
  model: 'claude-opus-5-6',
  messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'hi' }],
  maxTokens: 1000,
  temperature: 0.1,
  ...over,
});
const SCHEMA = { type: 'object' as const, properties: { a: { type: 'string' } } };
const sent = () => create.mock.calls[0][0];

beforeEach(() => {
  create.mockReset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const NEWEST = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-9'];

describe('requests to Claude models that refuse temperature and forced tools', () => {
  it.each(NEWEST)('%s: JSON with a schema uses tool_choice auto', async (model) => {
    reply(text('Here it is.'), json('{"a":'), json('"x"}'), stop('tool_use'));
    const r = await completeAI(ask({ model, jsonMode: true, jsonSchema: SCHEMA, thinking: false }));
    expect(r.content).toBe('{"a":"x"}');
    expect(sent()).not.toHaveProperty('temperature');
    expect(sent()).not.toHaveProperty('thinking');
    expect(sent().tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
    expect(sent().tools[0].input_schema).toEqual(SCHEMA);
    expect(sent().system).toMatch(/^SYS\n\n.*emit_json_result/);
    // Thinking cannot be turned off, so it must not eat the 1,000 tokens.
    expect(sent().max_tokens).toBe(9000);
    expect(sent().output_config).toEqual({ effort: 'low' });
  });

  it('takes plain JSON text when the model does not call the tool', async () => {
    reply(text('{"a":"x"}'), stop('end_turn'));
    const r = await completeAI(ask({ jsonMode: true, jsonSchema: SCHEMA }));
    expect(r.content).toBe('{"a":"x"}');
  });

  it('asks for JSON text, with no tool, when there is no schema', async () => {
    reply(text('{"a":'), text('"x"}'), stop('end_turn'));
    const tokens: string[] = [];
    let done = '';
    for await (const e of streamAI(ask({ jsonMode: true }))) {
      if (e.type === 'token') tokens.push(e.text);
      if (e.type === 'done') done = e.content;
    }
    expect(tokens.join('')).toBe('{"a":"x"}');
    expect(done).toBe('{"a":"x"}');
    expect(sent()).not.toHaveProperty('tools');
    expect(sent()).not.toHaveProperty('tool_choice');
  });

  it('keeps the effort and budget of a caller that asks for thinking', async () => {
    reply(text('ok'), stop('end_turn'));
    await completeAI(ask({ thinking: true, effort: 'high', maxTokens: 32000 }));
    expect(sent()).toMatchObject({ max_tokens: 64000, thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' } });
    expect(sent()).not.toHaveProperty('temperature');
  });

  it('never lowers a budget and stays within the model limit', async () => {
    reply(text('ok'), stop('end_turn'));
    await completeAI(ask({ maxTokens: 125000 }));
    expect(sent().max_tokens).toBe(128000);
  });

  it('reports a refusal once, without a second paid request', async () => {
    reply(stop('refusal'));
    await expect((async () => { for await (const _ of streamAI(ask({}))) { /* read */ } })()).rejects.toThrow(/declined/);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('Claude models that still take the forced tool', () => {
  it('claude-haiku-4-5 keeps temperature and the forced tool', async () => {
    const model = 'claude-haiku-4-5-20251001';
    reply(json('{"a":"x"}'), stop('tool_use'));
    await completeAI(ask({ model, jsonMode: true, jsonSchema: SCHEMA }));
    expect(sent()).toMatchObject({ max_tokens: 1000, temperature: 0.1, system: 'SYS', tool_choice: { type: 'tool', name: 'emit_json_result' } });
    expect(sent()).not.toHaveProperty('output_config');
  });

  it('claude-haiku-5-5 still takes the forced tool', async () => {
    reply(json('{"a":"x"}'), stop('tool_use'));
    await completeAI(ask({ model: 'claude-haiku-5-5', jsonMode: true, jsonSchema: SCHEMA }));
    expect(sent().tool_choice).toEqual({ type: 'tool', name: 'emit_json_result' });
    expect(sent()).not.toHaveProperty('temperature');
  });

  it('a saved id that left the catalog is sent as its replacement', async () => {
    reply(json('{"a":"x"}'), stop('tool_use'));
    await completeAI(ask({ model: 'claude-opus-4-8', jsonMode: true, jsonSchema: SCHEMA }));
    expect(sent()).toMatchObject({ model: 'claude-opus-5-5', tool_choice: { type: 'auto' } });
  });

  it('room for thinking always comes on top, so a higher limit never gives a smaller one', async () => {
    reply(stop('end_turn'));
    await completeAI(ask({ model: 'claude-opus-5-5', thinking: true, effort: 'high', maxTokens: 2048 }));
    expect(sent().max_tokens).toBe(34048);
    create.mockReset();
    reply(stop('end_turn'));
    await completeAI(ask({ model: 'claude-opus-5-5', thinking: true, effort: 'high', maxTokens: 32000 }));
    expect(sent().max_tokens).toBe(64000);
  });

  it('a JSON call uses the effort only when thinking is on', async () => {
    for (const [thinking, effort] of [[undefined, 'low'], [false, 'low'], [true, 'high']] as const) {
      create.mockReset();
      reply(json('{"a":"x"}'), stop('tool_use'));
      await completeAI(ask({ jsonMode: true, jsonSchema: SCHEMA, effort: 'high', thinking }));
      expect(sent().output_config).toEqual({ effort });
    }
  });

  it('keeps an effort the caller set without asking for thinking', async () => {
    reply(stop('end_turn'));
    await completeAI(ask({ model: 'claude-opus-5-5', effort: 'high' }));
    expect(sent().output_config).toEqual({ effort: 'high' });
    create.mockReset();
    reply(stop('end_turn'));
    await completeAI(ask({ model: 'claude-opus-5-5', effort: 'high', thinking: false }));
    expect(sent().output_config).toEqual({ effort: 'low' });
  });
});
