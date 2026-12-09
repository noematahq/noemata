import type { DBEngine } from '../../../db/db_engine.ts';
import type { FrameFixture } from '../fixtures/frames.ts';
import type { IntegrationDataset } from '../frames_integration_context.ts';
import type { GetSuiteContext } from '../suite_context.ts';
import {
  createFrameHarness,
  type FrameHarness,
  type FrameHarnessOptions,
} from './frame_harness.ts';

/**
 * Run a page-centric scenario against a fresh, isolated dataset.
 *
 * Creates a dataset, builds a frame definition from its (qualified) table
 * names, wires a {@link FrameHarness} to the shared engine, and tears both
 * down afterwards. The callback ingests data (when/however the scenario needs —
 * none, partial, or incrementally for live updates) and drives the engine.
 */
export async function withFrame(
  get: GetSuiteContext,
  buildFrame: (data: IntegrationDataset) => FrameFixture,
  fn: (ctx: { harness: FrameHarness; data: IntegrationDataset; engine: DBEngine }) => Promise<void>,
  options?: FrameHarnessOptions,
): Promise<void> {
  const { engine, createDataset } = get();
  const data = await createDataset();
  let harness: FrameHarness | undefined;
  try {
    harness = await createFrameHarness(engine, buildFrame(data), options);
    await fn({ harness, data, engine });
  } finally {
    harness?.dispose();
    await data.dispose();
  }
}
