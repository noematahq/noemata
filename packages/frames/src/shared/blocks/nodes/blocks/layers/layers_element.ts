import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';

type ElementLayersInput = {
  children: Node[];
};

export type ElementLayers = {
  '@element/layers': ElementLayersInput;
};
