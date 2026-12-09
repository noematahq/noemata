import * as path from 'node:path';
import type { Rule } from 'eslint';

/**
 * Pattern for valid filenames: lowercase letters, numbers, dots, underscores
 */
const VALID_FILENAME_PATTERN = /^[a-z0-9._]+$/;

/**
 * Rule: filename-format
 *
 * Enforces that filenames in apps/ and packages/ directories only contain
 * lowercase letters, numbers, dots, and underscores.
 */
export const filenameFormatRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Enforce filenames to only contain lowercase, alphanumeric, dot, and underscore characters',
    },
    schema: [],
    messages: {
      invalid_filename:
        'Filename "{{filename}}" contains invalid characters. Only lowercase letters, numbers, dots, and underscores are allowed.',
    },
  },
  create(context) {
    const filename = context.filename;

    // Only check files in apps/ or packages/ directories
    const is_in_apps_or_packages = /[/\\](apps|packages)[/\\]/.test(filename);
    if (!is_in_apps_or_packages) {
      return {};
    }

    // Normalize path separators for cross-platform compatibility (Windows uses \, Unix uses /)
    const normalized_filename = filename.replace(/\\/g, '/');
    const basename = path.basename(normalized_filename);

    // Check if the filename matches the valid pattern
    if (!VALID_FILENAME_PATTERN.test(basename)) {
      context.report({
        loc: { line: 1, column: 0 },
        messageId: 'invalid_filename',
        data: {
          filename: basename,
        },
      });
    }

    return {};
  },
};
