import { describe, expect, it } from 'vitest';
import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import { capturedBlockTitle, toAgentBlock, toBlockAttachments } from './use_add_blocks_to_chat.ts';

describe('capturedBlockTitle', () => {
  it.each([
    [{ '@block/panel': { title: 'Latency', '@block/plot': {} } }, 'Latency'],
    [{ '@block/table': { from: 'rows' } }, '@block/table'],
    [{ '@block/panel': { title: '  ' } }, '@block/panel'],
    [{ '@block/text': 'hello' }, '@block/text'],
    [null, 'Block'],
  ])('reads %j as %s', (fragment, title) => {
    expect(capturedBlockTitle(fragment)).toBe(title);
  });
});

describe('toAgentBlock', () => {
  const fragment = { '@block/panel': { title: 'Latency' } };
  const block = { '@block/context': { frame: { frame_id: 'services/checkout' }, ...fragment } };

  function captured(capture: Partial<CapturedStandaloneBlock['capture']>): CapturedStandaloneBlock {
    return {
      block,
      warnings: ['a warning'],
      capture: { nodeId: '$/0', fragment, reads: [], localTemplates: {}, ...capture },
    } as CapturedStandaloneBlock;
  }

  it('describes the source, the frame and the standalone block', () => {
    expect(
      toAgentBlock(
        captured({
          source: { path: '@frames/services/index.frame.json', line: 12 },
          frame: { frameId: 'services/checkout' },
        }),
        '/ws/',
      ),
    ).toEqual({
      title: 'Latency',
      file: {
        workspace_path: '@frames/services/index.frame.json',
        absolute_path: '/ws/@frames/services/index.frame.json',
      },
      line: 12,
      frame_id: 'services/checkout',
      block,
      warnings: ['a warning'],
    });
  });

  it('uses null for what the capture does not hold', () => {
    expect(toAgentBlock(captured({}), null)).toEqual({
      title: 'Latency',
      file: null,
      line: null,
      frame_id: null,
      block,
      warnings: ['a warning'],
    });
  });
});

describe('toBlockAttachments', () => {
  function selected(title: string, screenshot: Promise<Blob>) {
    const fragment = { '@block/panel': { title } };
    return {
      captured: {
        block: fragment,
        warnings: [],
        capture: { nodeId: '$/0', fragment, reads: [], localTemplates: {} },
      } as CapturedStandaloneBlock,
      screenshot,
      domRead: Promise.resolve(),
    };
  }

  it('names each screenshot after its block and keeps a block whose screenshot failed', async () => {
    const attachments = await toBlockAttachments(
      [
        selected('Latency', Promise.resolve(new Blob([new Uint8Array([1, 2, 3])]))),
        selected('Errors', Promise.reject(new Error('capture failed'))),
      ],
      null,
    );

    expect(
      attachments.map(({ block, screenshot }) => ({ title: block.title, screenshot })),
    ).toEqual([
      {
        title: 'Latency',
        screenshot: { name: 'Latency.png', media_type: 'image/png', data: 'AQID' },
      },
      { title: 'Errors', screenshot: null },
    ]);
  });
});
