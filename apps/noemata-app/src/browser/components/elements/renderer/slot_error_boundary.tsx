import { Component, type ContextType, type ErrorInfo, type ReactNode } from 'react';
import { ComponentRenderContext } from '@noemata/frames/browser/renderer/component_render_context.tsx';
import type { SnapshotNode } from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import { BlockErrorState } from './states/block_error_state.tsx';

interface SlotErrorBoundaryProps {
  node: SnapshotNode;
  children: ReactNode;
}

interface SlotErrorBoundaryState {
  error: Error | null;
}

/**
 * Per-slot error boundary. Catches React rendering errors from individual
 * component elements and displays them inline without crashing the tree.
 *
 * On catch, the engine is asked to build a {@link RuntimeError} for the
 * snapshot node so the logged message includes the originating block's
 * source snippet (same format as engine-thrown errors). React's runtime
 * also logs the caught error separately — we accept the duplicate to
 * keep our log line attached to the block context.
 */
export class SlotErrorBoundary extends Component<SlotErrorBoundaryProps, SlotErrorBoundaryState> {
  static contextType = ComponentRenderContext;
  declare context: ContextType<typeof ComponentRenderContext>;

  constructor(props: SlotErrorBoundaryProps) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): SlotErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const { node } = this.props;
    const nodeId = node.debug?.nodeId ?? null;
    const runtimeError = nodeId ? this.context?.engine.buildRuntimeError(nodeId, error) : null;
    // eslint-disable-next-line no-console
    console.error(
      `[ComponentElementSlot] Error rendering ${node.type} (nodeId=${nodeId ?? '?'}):`,
      runtimeError ?? error,
      info,
    );
  }

  componentDidUpdate(prevProps: SlotErrorBoundaryProps) {
    if (this.state.error && prevProps.node.type !== this.props.node.type) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return <BlockErrorState type={this.props.node.type} message={this.state.error.message} />;
    }
    return this.props.children;
  }
}
