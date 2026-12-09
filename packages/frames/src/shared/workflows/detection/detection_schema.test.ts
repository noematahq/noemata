import { expect, test } from 'vitest';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { detectionGroupNames } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';

test.each(['detection_kind', 'alert_transition', 'severity', 'has_data'])(
  'rejects a group dimension that would be overwritten by %s',
  (name) => {
    expect(() => detectionGroupNames({ group_by: name })).toThrow(DetectionConfigError);
  },
);
