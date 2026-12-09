import { NodeHost } from './node_host.ts';

class ProcessHost extends NodeHost {}

/**
 * The node host of the nodes that module constants hold, such as the empty
 * view. It lives as long as the process, and no code disposes it.
 */
export const PROCESS_HOST: NodeHost = new ProcessHost();
