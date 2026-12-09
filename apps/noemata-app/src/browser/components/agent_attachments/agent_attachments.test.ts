import { describe, expect, it, vi } from 'vitest';
import type { AgentBlock } from '@noemata/specs/api/agent/agent_block.ts';
import type { AgentIssue } from '@noemata/specs/api/agent/agent_issue.ts';
import { AGENT_IMAGES_MAX_BASE64_LENGTH } from '@noemata/specs/api/agent/agent_image.ts';
import { AgentAttachments, attachmentImage } from './agent_attachments.ts';

function block(title: string): AgentBlock {
  return { title, file: null, line: null, frame_id: null, block: {}, warnings: [] };
}

function issue(message: string): AgentIssue {
  return {
    file: { workspace_path: '@frames/a.page.json', absolute_path: null },
    severity: 'error',
    message,
    pointer: null,
    line: null,
    context: null,
  };
}

function titles(attachments: AgentAttachments): string[] {
  return attachments.current().map((attachment) => {
    if ('block' in attachment) {
      return attachment.block.title;
    }
    return 'image' in attachment ? attachment.image.name : attachment.issue.message;
  });
}

describe('AgentAttachments', () => {
  it('appends blocks and images, removes one by id, and clears', () => {
    const attachments = new AgentAttachments();
    const listener = vi.fn();
    attachments.subscribe(listener);

    attachments.addBlocks([
      { block: block('a'), screenshot: null },
      { block: block('b'), screenshot: null },
    ]);
    attachments.addImages([{ name: 'c', media_type: 'image/png', data: 'AQID' }]);
    expect(titles(attachments)).toEqual(['a', 'b', 'c']);

    attachments.remove(attachments.current()[1]!.id);
    expect(titles(attachments)).toEqual(['a', 'c']);

    attachments.clear();
    expect(titles(attachments)).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('leaves out an image that would exceed the size limit and keeps a later one that fits', () => {
    const attachments = new AgentAttachments();
    const listener = vi.fn();
    attachments.subscribe(listener);
    const first = {
      name: 'first.png',
      media_type: 'image/png' as const,
      data: 'A'.repeat(AGENT_IMAGES_MAX_BASE64_LENGTH - 4),
    };
    expect(attachments.addImages([first])).toEqual([]);

    // Two reads that finished together each see the remaining capacity here.
    expect(
      attachments.addImages([{ name: 'big.png', media_type: 'image/png', data: 'AAAAAA' }]),
    ).toEqual(['big.png']);
    expect(
      attachments.addImages([{ name: 'small.png', media_type: 'image/png', data: 'AQID' }]),
    ).toEqual([]);
    expect(titles(attachments)).toEqual(['first.png', 'small.png']);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('counts block screenshots against the image limit and keeps a block whose screenshot does not fit', () => {
    const attachments = new AgentAttachments();
    const screenshot = (length: number) => ({
      name: 'block.png',
      media_type: 'image/png' as const,
      data: 'A'.repeat(length),
    });

    expect(
      attachments.addBlocks([
        { block: block('fits'), screenshot: screenshot(AGENT_IMAGES_MAX_BASE64_LENGTH - 4) },
        { block: block('large'), screenshot: screenshot(8) },
      ]),
    ).toEqual(['large']);
    expect(
      attachments.addImages([{ name: 'pasted.png', media_type: 'image/png', data: 'AAAAAAAA' }]),
    ).toEqual(['pasted.png']);
    expect(
      titles(attachments).map((title, index) => [
        title,
        attachmentImage(attachments.current()[index]!) !== null,
      ]),
    ).toEqual([
      ['fits', true],
      ['large', false],
    ]);
  });

  it('adds each distinct finding once', () => {
    const attachments = new AgentAttachments();
    attachments.addIssues([issue('a'), issue('b')]);
    attachments.addIssues([issue('b'), issue('c')]);
    expect(titles(attachments)).toEqual(['a', 'b', 'c']);
    expect(attachmentImage(attachments.current()[0]!)).toBeNull();
  });

  it('stops notifying a listener that unsubscribed', () => {
    const attachments = new AgentAttachments();
    const listener = vi.fn();
    attachments.subscribe(listener)();
    attachments.addBlocks([{ block: block('a'), screenshot: null }]);
    expect(listener).not.toHaveBeenCalled();
  });
});
