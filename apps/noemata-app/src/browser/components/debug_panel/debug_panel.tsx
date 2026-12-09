import { useCurrentFrame } from '../current_view/use_current_frame.ts';
import { useFileEditorContext } from '../editor_panel/use_file_editor_context.ts';
import { useSidePanelContext } from '../side_panel/use_side_panel_context.ts';
import { useFrameRunTelemetry } from './use_frame_run_telemetry.ts';
import { DebugPanelView } from './debug_panel_view.tsx';
import { useQueryAnalyzer } from './query_analyzer.ts';

/**
 * Supplies the current frame, captured telemetry, the query analyzer, and file
 * actions to {@link DebugPanelView}. Clear empties the span capture.
 */
export function DebugPanel() {
  const { debug, lastFocused } = useSidePanelContext();
  const frame = useCurrentFrame();
  const { openFile } = useFileEditorContext();
  const { telemetry, clear } = useFrameRunTelemetry();
  const analyzer = useQueryAnalyzer();
  return (
    <DebugPanelView
      frameTitle={frame?.title ?? null}
      inspectables={telemetry.inspectables}
      loadStart={telemetry.loadStart}
      analyzer={analyzer}
      onOpenSource={({ path, line }) => openFile(path, line != null ? { line } : undefined)}
      onClose={debug.close}
      onClear={clear}
      active={lastFocused === 'debug'}
    />
  );
}
