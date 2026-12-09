import { Text } from '@chakra-ui/react';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';

/** Shows `error` for a failed step, or the step's run time when it is known. */
export function ToolStatus({ error, durationMs }: { error: boolean; durationMs?: number }) {
  if (error) {
    return (
      <Text flexShrink="0" textStyle="caption" color="fg.error" fontWeight="medium">
        error
      </Text>
    );
  }
  if (durationMs == null) {
    return null;
  }
  return (
    <Text flexShrink="0" textStyle="caption" color="fg.subtle">
      {formatDurationAuto(durationMs)}
    </Text>
  );
}
