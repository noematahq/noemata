#!/usr/bin/env node
import { appendFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
let threadId = '';
let turnId = '';
const complete = (status: string, error: unknown = null) =>
  send({
    method: 'turn/completed',
    params: { threadId, turn: { id: turnId, status, error } },
  });
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const request = JSON.parse(line);
  appendFileSync('codex-rpc.jsonl', `${line}\n`);
  const reply = (result: unknown) => send({ id: request.id, result });
  switch (request.method) {
    case 'initialize':
      reply({});
      break;
    case 'model/list':
      reply({
        data: [
          {
            model: request.params.cursor ? 'small' : 'large',
            displayName: request.params.cursor ? 'Small' : 'Large',
            hidden: false,
            isDefault: !request.params.cursor,
            supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'low' }],
          },
        ],
        nextCursor: request.params.cursor ? null : 'next',
      });
      break;
    case 'account/read':
      // Tests sign the fake out by creating `codex-logged-out` in its working directory.
      reply({
        account: existsSync('codex-logged-out') ? null : { type: 'chatgpt', planType: 'pro' },
        requiresOpenaiAuth: true,
      });
      break;
    case 'thread/start':
    case 'thread/resume':
      threadId = request.params.threadId ?? randomUUID();
      reply({ thread: { id: threadId } });
      break;
    case 'turn/start': {
      turnId = randomUUID();
      reply({ turn: { id: turnId } });
      send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
      // A turn that answers several prompts carries one text item per prompt.
      const text = request.params.input
        .filter((item: { type: string }) => item.type === 'text')
        .map((item: { text: string }) => item.text)
        .join(' | ');
      if (text.startsWith('wait')) {
        break;
      }
      if (text.startsWith('crash')) {
        process.exit(7);
      }
      if (text.startsWith('unauthorized')) {
        complete('failed', {
          message: 'Your access token could not be refreshed.',
          codexErrorInfo: 'unauthorized',
        });
        break;
      }
      const item = {
        type: 'commandExecution',
        id: randomUUID(),
        command: 'echo hello',
        cwd: process.cwd(),
        status: 'inProgress',
      };
      send({ method: 'item/started', params: { threadId, turnId, item } });
      send({
        method: 'item/completed',
        params: {
          threadId,
          turnId,
          item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: 'hello' },
        },
      });
      send({
        method: 'item/completed',
        params: {
          threadId,
          turnId,
          item: { type: 'agentMessage', id: randomUUID(), text: `echo: ${text}` },
        },
      });
      send({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId,
          turnId,
          tokenUsage: {
            total: { totalTokens: 900, inputTokens: 800, outputTokens: 100 },
            last: {
              totalTokens: 900,
              inputTokens: 800,
              cachedInputTokens: 0,
              outputTokens: 100,
              reasoningOutputTokens: 60,
            },
            modelContextWindow: 272_000,
          },
        },
      });
      complete('completed');
      break;
    }
    case 'turn/interrupt':
      reply({});
      complete('interrupted');
      break;
    case 'thread/name/set':
    case 'thread/delete':
      reply({});
      break;
    case 'initialized':
      break;
    default:
      send({ id: request.id, error: { message: 'unsupported method' } });
  }
});
