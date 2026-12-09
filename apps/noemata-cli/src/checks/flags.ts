import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';
import { OVERLAY_FLAG_OPTIONS } from '../util/overlay_options.ts';

/** File selection and progress flags shared by validate and test. */
export const CHECK_FLAG_OPTIONS = {
  project: {
    type: 'string',
    short: 'p',
    description: 'Path to the project directory (defaults to the nearest ancestor).',
  },

  changed: {
    type: 'boolean',
    description:
      'Use added, edited, and deleted draft files to select affected frames and workflows. Combines with --files.',
  },
  files: {
    type: 'string',
    multiple: true,
    description:
      "Check only the frames a change to these files invalidates in the dependency graph — the files themselves plus every frame that transitively references them (shared views, templates, route chains). Each value is a concrete file path or a glob matched against workspace paths; '{' and '}' match literally, so a glob can span a parameterized frame path ('@frames/**/{ServiceName}/**'). Repeatable.",
  },
  hook: {
    type: 'boolean',
    description:
      'Read the edited file from a Claude Code PostToolUse payload on stdin, validate the frames it affects (mode from the project config), and exit 2 with errors on stderr so the agent can fix them. Used by the installed hook.',
  },
  progress: {
    type: 'string',
    description:
      'How to report progress: spinner (one redrawn line) or lines (a line per finished frame state or workflow, and a line every 5s for one still running). Defaults to spinner on a TTY and lines otherwise. The summary prints at the end either way.',
  },
  'more-progress': {
    type: 'boolean',
    description:
      'Add a start line per item and, on each finished line, the window it read, its params, and its timings. Implies --progress lines.',
  },
  ...OVERLAY_FLAG_OPTIONS,
} satisfies RunOptionsConfig;
