import { describe, expect, it } from 'vitest';
import type { ValidationDiagnostic } from '@noemata/frames/shared/store/validation_diagnostics.ts';
import { formatDiagnosticsByFile, renderCheckDiagnostics } from './format_diagnostics.ts';

const diagnostic = (overrides: Partial<ValidationDiagnostic>): ValidationDiagnostic => ({
  id: 'svc',
  path: '@frames/svc.page.json',
  line: 1,
  column: 1,
  pointer: null,
  message: 'Broken',
  snippet: null,
  ...overrides,
});

describe('formatDiagnosticsByFile', () => {
  it('renders one block per file with cwd-relative locations and indented snippets', () => {
    expect(
      formatDiagnosticsByFile(
        [
          diagnostic({ line: 3, column: 5, message: 'First', snippet: '> 3 | "page": {}' }),
          diagnostic({ line: 7, column: 2, message: 'Second' }),
          diagnostic({ path: '@frames/svc.frame.json', message: 'Third' }),
        ],
        { projectDir: '/work/project', cwd: '/work' },
      ),
    ).toEqual([
      [
        'project/@frames/svc.page.json:3:5 First',
        '  > 3 | "page": {}',
        'project/@frames/svc.page.json:7:2 Second',
      ].join('\n'),
      'project/@frames/svc.frame.json:1:1 Third',
    ]);
  });
});

describe('renderCheckDiagnostics', () => {
  it('lists validation blocks before test output and counts issues and test failures', () => {
    expect(
      renderCheckDiagnostics(
        {
          validation: {
            errors: [diagnostic({ message: 'First' }), diagnostic({ line: 2, message: 'Second' })],
            warnings: [diagnostic({ path: '@frames/svc.frame.json', message: 'Careful' })],
          },
          tests: {
            errors: ['svc: query failed'],
            warnings: ['default.events: the table does not exist.'],
          },
        },
        { projectDir: '/work', cwd: '/work' },
      ),
    ).toEqual({
      errors: [
        '@frames/svc.page.json:1:1 First\n@frames/svc.page.json:2:1 Second',
        'svc: query failed',
      ],
      warnings: ['@frames/svc.frame.json:1:1 Careful', 'default.events: the table does not exist.'],
      errorCount: 3,
    });
  });
});
