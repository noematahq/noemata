import { NodeHost } from '@noemata/std/node_host.ts';

class TestNodeHost extends NodeHost {}

/**
 * The node host of the instance nodes that a test or a story builds without a
 * `PageRenderHost`. It lives as long as the process, so no test disposes it.
 */
export const TEST_NODE_HOST: NodeHost = new TestNodeHost();
