import type { File } from '@noemata/cwd/file_system';
import { editAuthoredJSON, isObject } from '../helpers/authored_json.ts';

export const METRIC_LOG_CURRENT_DEFAULT_MIGRATION = '2026-12-10-metric-log-current-default';

/** The override of the `@clickhouse` pack's system log inline views. */
const SYSTEM_LOGS_OVERRIDE =
  '@frames/@clickhouse/views/metrics/system_logs.resources.overrides.json';

/** The `enabled` default of each `metric_log` entry before and after the pack change. */
const DEFAULTS = {
  metric_log: { before: true, after: false },
  metric_log_all: { before: false, after: false },
  metric_log_current: { before: false, after: true },
};

/**
 * Preserves the `metric_log` selection of an override that sets `enabled` on
 * any `metric_log` entry after the pack changes its default to
 * `metric_log_current`. For each entry whose `enabled` the override leaves to
 * a default that changed, the migration writes the default from before the
 * change. It leaves every other override and file unchanged, regardless of
 * schema version.
 */
export function upgradeMetricLogCurrentDefault(file: File): File {
  if (file.path !== SYSTEM_LOGS_OVERRIDE) {
    return file;
  }
  return editAuthoredJSON(file, (root, set) => {
    const resources = isObject(root) ? root.resources : undefined;
    if (!isObject(resources)) {
      return;
    }
    const sets = (key: string) => {
      const entry = resources[key];
      return isObject(entry) && Object.hasOwn(entry, 'enabled');
    };
    const keys = Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[];
    if (!keys.some(sets)) {
      return;
    }
    for (const key of keys) {
      const { before, after } = DEFAULTS[key];
      if (sets(key) || before === after) {
        continue;
      }
      if (isObject(resources[key])) {
        set(['resources', key, 'enabled'], before);
      } else {
        set(['resources', key], { enabled: before });
      }
    }
  });
}
