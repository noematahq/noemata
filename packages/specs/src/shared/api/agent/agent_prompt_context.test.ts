import { describe, expect, it } from 'vitest';
import type { AgentBlock } from './agent_block.ts';
import type { AgentImage } from './agent_image.ts';
import type { AgentIssue } from './agent_issue.ts';
import type { AgentView } from './agent_view.ts';
import { appendPromptContext, splitPromptContext } from './agent_prompt_context.ts';

const VIEW: AgentView = {
  title: 'Checkout',
  path: 'services/checkout',
  frame: { route: 'services/{ServiceName}', frame_id: 'services/checkout' },
  file: { workspace_path: '@frames/services/index.frame.json', absolute_path: '/ws/@frames/a' },
  open_notebook: null,
  context: { timerange: { from: 'now-15m', to: 'now' } },
  meta: [],
};

const BLOCK: AgentBlock = {
  title: 'Latency',
  file: { workspace_path: '@frames/services/index.frame.json', absolute_path: null },
  line: 12,
  frame_id: 'services/checkout',
  block: { '@block/context': { filters: ["a = '</attached_blocks>'"], '@block/text': 'x' } },
  warnings: [],
};

const ISSUE: AgentIssue = {
  file: { workspace_path: '@frames/services/index.frame.json', absolute_path: null },
  severity: 'error',
  message: 'Unknown template "tabs/overvew"',
  pointer: '/block/@block/use',
  line: null,
  context: null,
};

const IMAGE: AgentImage = {
  name: 'chart.png',
  media_type: 'image/png',
  path: '/ws/.data/agent/sessions/s/images/i.png',
};

describe('appendPromptContext', () => {
  it('returns the text when there is no context', () => {
    expect(appendPromptContext('Why?', { images: [], blocks: [], issues: [], view: null })).toBe(
      'Why?',
    );
  });

  it('appends the images, the blocks, the issues, then the view, as JSON sections', () => {
    expect(
      appendPromptContext('Why?', {
        images: [IMAGE],
        blocks: [BLOCK],
        issues: [ISSUE],
        view: VIEW,
      }),
    ).toBe(
      [
        'Why?',
        `<attached_images>\n${JSON.stringify([IMAGE], null, 2)}\n</attached_images>`,
        `<attached_blocks>\n${JSON.stringify([BLOCK], null, 2)}\n</attached_blocks>`,
        `<attached_issues>\n${JSON.stringify([ISSUE], null, 2)}\n</attached_issues>`,
        `<current_view>\n${JSON.stringify(VIEW, null, 2)}\n</current_view>`,
      ].join('\n\n'),
    );
  });
});

describe('splitPromptContext', () => {
  it.each([
    { images: [], blocks: [], issues: [], view: null },
    { images: [], blocks: [], issues: [], view: VIEW },
    { images: [], blocks: [BLOCK], issues: [], view: null },
    { images: [IMAGE], blocks: [], issues: [], view: null },
    { images: [], blocks: [], issues: [ISSUE], view: null },
    { images: [IMAGE, IMAGE], blocks: [BLOCK, BLOCK], issues: [ISSUE, ISSUE], view: VIEW },
  ])(
    'round-trips $images.length image(s), $blocks.length block(s), $issues.length issue(s), view $view.title',
    (context) => {
      expect(splitPromptContext(appendPromptContext('Why is this slow?', context))).toEqual({
        text: 'Why is this slow?',
        ...context,
      });
    },
  );

  it('keeps a tag that the user typed in the text', () => {
    expect(splitPromptContext('Explain <current_view> and <attached_blocks> here')).toEqual({
      text: 'Explain <current_view> and <attached_blocks> here',
      images: [],
      blocks: [],
      issues: [],
      view: null,
    });
  });

  it('removes an incomplete view section', () => {
    expect(splitPromptContext('Why? <current_view> { "title": "Chec')).toEqual({
      text: 'Why?',
      images: [],
      blocks: [],
      issues: [],
      view: null,
    });
  });

  it('removes a blocks section that was cut short', () => {
    const stored = appendPromptContext('Why?', {
      images: [],
      blocks: [BLOCK],
      issues: [],
      view: VIEW,
    });
    expect(splitPromptContext(stored.slice(0, 80))).toEqual({
      text: 'Why?',
      images: [],
      blocks: [],
      issues: [],
      view: null,
    });
  });
});
