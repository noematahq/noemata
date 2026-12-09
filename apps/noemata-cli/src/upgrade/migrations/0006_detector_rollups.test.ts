import { expect, it } from 'vitest';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { upgradeDetectorRollups } from './0006_detector_rollups.ts';

const file = (value: unknown, path = '@frames/rules.workflows.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });
const changes = {
  from: 'samples',
  value: 'avg(Value)',
  window: '1d',
  source_retention: '7d',
  component_store: { catch_up: { max_source_range: '1d' } },
};

it.each([undefined, 4])(
  'removes retired fields and advances state generation from %s exactly once',
  (version) => {
    const before = file({
      workflows: {
        check: {
          title: 'Changes',
          enabled: true,
          schedule: false,
          ...(version === undefined ? {} : { version }),
          execute: { detect: { changes } },
        },
      },
    });
    const after = upgradeDetectorRollups(before);
    expect(JSON.parse(textContents(after.contents))).toEqual({
      workflows: {
        check: {
          title: 'Changes',
          enabled: true,
          schedule: false,
          version: (version ?? 1) + 1,
          execute: { detect: { changes: { from: 'samples', value: 'avg(Value)', window: '1d' } } },
        },
      },
    });
    expect(upgradeDetectorRollups(after)).toEqual(after);
  },
);

it('requires an explicit SLI decision for custom burn-rate SQL', () => {
  expect(() =>
    upgradeDetectorRollups(
      file({
        workflows: {
          check: {
            execute: {
              burn_rate: { from: 'samples', bad: 'countIf(Value > 0)', total: 'count()' },
            },
          },
        },
      }),
    ),
  ).toThrow('choose an SLI measure');
});

it('requires explicit consumer version updates for templates and overlays', () => {
  expect(() =>
    upgradeDetectorRollups(
      file(
        { templates: { workflows: { check: { reference: { execute: { changes } } } } } },
        '@frames/rules.templates.json',
      ),
    ),
  ).toThrow('every affected workflow');
  expect(() =>
    upgradeDetectorRollups(
      file(
        { workflows: { check: { execute: { changes } } } },
        '@frames/rules.workflows.overrides.json',
      ),
    ),
  ).toThrow('every affected workflow');
});

it('preserves current declarations and opaque data', () => {
  const current = file({
    workflows: {
      check: { version: 2, execute: { burn_rate: { from: 'samples', sli: 'Availability' } } },
      data: { execute: { steps: [{ '@expr/literal': { execute: { changes } } }] } },
    },
  });
  expect(upgradeDetectorRollups(current)).toEqual(current);
});
