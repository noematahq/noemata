#!/usr/bin/env node
// Fake Claude Code CLI for tests. It reads one stream-json user message from
// stdin and writes stream-json events. `wait` blocks until signalled, `pause`
// waits one second, and `crash` exits without a result. Prompts with a current
// view produce an event with the view path. It stores session IDs under
// `.fake-sessions` and rejects invalid `--resume` and `--session-id` values.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);

function flag(name: string): string {
  const index = args.indexOf(name);
  return index === -1 ? '' : (args[index + 1] ?? '');
}

const sessionId = flag('--session-id') || flag('--resume');
const stored = join('.fake-sessions', sessionId);
if (flag('--resume') && !existsSync(stored)) {
  process.stderr.write(`No conversation found with session ID: ${sessionId}\n`);
  process.exit(1);
}
if (flag('--session-id') && existsSync(stored)) {
  process.stderr.write(`Error: Session ID ${sessionId} is already in use.\n`);
  process.exit(1);
}
mkdirSync('.fake-sessions', { recursive: true });
writeFileSync(stored, '');

type Content = string | Array<{ type: string; text?: string }>;
const input = JSON.parse(readFileSync(0, 'utf8')) as { message: { content: Content } };
const { content } = input.message;
// A turn that answers several prompts carries one text block per prompt.
const text =
  typeof content === 'string'
    ? content
    : content
        .filter((part) => part.type === 'text')
        .map((part) => part.text ?? '')
        .join(' | ');
const imageCount =
  typeof content === 'string' ? 0 : content.filter((part) => part.type === 'image').length;
const [beforeView = '', view] = text.split('\n\n<current_view>\n');
const [beforeBlocks = '', blocks] = beforeView.split('\n\n<attached_blocks>\n');
const [prompt = '', images] = beforeBlocks.split('\n\n<attached_images>\n');

function emit(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ session_id: sessionId, ...message })}\n`);
}

function say(text: string): void {
  emit({
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      content: [{ type: 'text', text }],
      usage: { input_tokens: 1000, cache_creation_input_tokens: 200, cache_read_input_tokens: 40 },
    },
  });
}

emit({ type: 'system', subtype: 'init' });
say(`echo: ${prompt}`);
if (images !== undefined) {
  const stored = JSON.parse(images.replace('</attached_images>', '')) as Array<{
    name: string;
    path: string;
  }>;
  const sizes = stored.map(({ name, path }) => `${name} (${readFileSync(path).length} bytes)`);
  say(`images: ${imageCount} in the message, stored ${sizes.join(', ')}`);
}
if (blocks !== undefined) {
  const attached = JSON.parse(blocks.replace('</attached_blocks>', '')) as Array<{ title: string }>;
  say(`blocks: ${attached.map((block) => block.title).join(', ')}`);
}
if (view !== undefined) {
  const { path } = JSON.parse(view.replace('</current_view>', '')) as { path: string };
  say(`view: ${path}`);
}

if (prompt === 'wait') {
  await new Promise((resolve) => setInterval(resolve, 60_000));
}
if (prompt === 'pause') {
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
if (prompt === 'crash') {
  process.stderr.write('boom\n');
  process.exit(1);
}
emit({
  type: 'result',
  subtype: 'success',
  is_error: false,
  total_cost_usd: 0,
  num_turns: 1,
  modelUsage: {
    'claude-fable-5-1': {
      inputTokens: 1000,
      cacheReadInputTokens: 40,
      cacheCreationInputTokens: 200,
      contextWindow: 1_000_000,
    },
  },
});
