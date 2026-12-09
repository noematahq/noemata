import { Stack } from '@chakra-ui/react';
import { useMemo } from 'react';
import type { RunInspectable } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { flattenInspectables } from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import { InspectableRow } from './inspectable_row.tsx';

export interface InspectableListProps {
  inspectables: RunInspectable[];
  onSelect(id: string): void;
}

/**
 * The root view: every inspectable flattened to one zebra-striped row —
 * the path-style ids carry the hierarchy.
 */
export function InspectableList({ inspectables, onSelect }: InspectableListProps) {
  const flat = useMemo(() => flattenInspectables(inspectables), [inspectables]);
  return (
    <Stack gap="none" paddingY="sm">
      {flat.map((node, index) => (
        <InspectableRow key={node.id} node={node} zebra={index % 2 === 1} onSelect={onSelect} />
      ))}
    </Stack>
  );
}
