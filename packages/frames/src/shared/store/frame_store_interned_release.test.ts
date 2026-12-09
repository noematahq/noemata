import { queryObjects } from 'node:v8';
import { lastValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { undisposedNodeHostCount } from '@noemata/std/node_host.ts';
import { NodeHostEntry } from '@noemata/std/node_host_entry.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import { RecordingInternedMark } from '@noemata/sql/testing/recording_interned_mark.ts';
import { Table } from '@noemata/table/table.ts';
import { releasedEntriesHeld } from '@noemata/sql/testing/released_entries.ts';
import {
  createMockDBEngine,
  createPreparingMockDBEngine,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { planSQL } from '../db/engine_plan.ts';
import { PreparedStatement } from '../db/prepared_statement.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { createMockCommandRunner } from '../commands/testing/mock_command_runner.ts';
import type { DBQueryContext } from '../db/frame_runtime.ts';
import { InstanceStatement } from '../db/instance_statement.ts';
import { ViewCompiler } from '../db/view_compiler.ts';
import { TEST_COMPILER_DRIVER, discovered } from '../testing/compile_view.ts';
import { createFrameFixture, type FrameFixture } from '../testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { detectStepOf } from '../workflows/detection/workflow_detection_steps.ts';
import { WorkflowRuntimeHost } from '../workflows/runtime/workflow_runtime_host.ts';
import type { FrameStore } from './frame_store.ts';
import { PageRenderHost } from './page_render_host.ts';
import { ViewLookupHost } from './view_lookup_host.ts';

const PATH = '@frames/svc/detectors.workflows.json';
const ADDED = '@frames/svc/added.workflows.json';
const BASE = '@frames/base/index.frame.json';
const SVC = '@frames/svc/index.frame.json';
const ERRORS = 'countIf(Severity = 17)';
const WARNINGS = 'countIf(Severity = 13)';

const threshold = (value: string) => ({
  title: 'Detector',
  enabled: true,
  schedule: { every: '1m' },
  execute: { threshold: { from: 'events', value } },
});
const workflows = (entries: Record<string, ReturnType<typeof threshold>>) =>
  JSON.stringify({ workflows: entries });
const base = (timestamp: string) =>
  JSON.stringify({ view: { tables: { events: { table: { from: 'events', timestamp } } } } });
const importer = JSON.stringify({
  view: { imports: { base: { tables: ['events'] } }, tables: {} },
});

const FILES = {
  [BASE]: base('Timestamp'),
  [SVC]: importer,
  [PATH]: workflows({ errors: threshold(ERRORS), warnings: threshold(WARNINGS) }),
};

/** Lets the store apply a written file and notify its subscribers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function write(files: FrameFixture, path: string, text: string): Promise<void> {
  await files.write(path, text);
  await flush();
}

/** Which of `texts` the interning table of `store` holds as a syntax. */
function holds(store: FrameStore, ...texts: string[]): boolean[] {
  const stored = new Set(Array.from(store.interning.syntaxes(), (syntax) => syntax.text));
  return texts.map((text) => stored.has(text));
}

/** Runs `step` and returns whether the store marked its interning table during it. */
async function marks(store: FrameStore, step: () => Promise<void>): Promise<boolean> {
  // No other store of this process marks, so a later mark is a mark of `store`.
  const probe = store.interning.mark();
  await step();
  return !probe.latest;
}

/** The values that a mark of the live owners of `store` cannot enter, by class name. */
function unentered(store: FrameStore): Record<string, number> {
  const mark = new RecordingInternedMark(store.interning);
  store.markLiveOwners(mark);
  return mark.unenteredCounts;
}

/**
 * Leases the workflow `name` on `host` and builds its detect step. A
 * function, so that no frame keeps the resolved workflow after it returned.
 * Returns the lease when `keep` is set, and releases it otherwise.
 */
async function occurrence(
  store: FrameStore,
  host: WorkflowRuntimeHost,
  name: string,
  keep = false,
): Promise<Disposable | null> {
  const { entries } = await store.listWorkflows(ALL_CATALOG_FILES);
  const entry = entries.find(({ ref }) => ref === `${PATH}#${name}`)!;
  const lease = await host.lease(entry.resolved, entry.path);
  detectStepOf(lease.instance, store.dialect.query);
  if (keep) {
    return lease;
  }
  lease[Symbol.dispose]();
  return null;
}

/**
 * The host entries on the heap after a garbage collection. A disposed entry
 * holds no value, so only a count tells whether a host still holds it.
 */
function liveHostEntries(): number {
  // `queryObjects` emits an experimental warning at its first call, and a passing run prints nothing.
  const { emitWarning } = process;
  process.emitWarning = () => undefined;
  try {
    return queryObjects(NodeHostEntry, { format: 'count' });
  } finally {
    process.emitWarning = emitWarning;
  }
}

describe('FrameStore interned release', () => {
  it('releases the entries of the owners that an update disposes, and does not mark in an update that disposes none', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    await occurrence(store, host, 'errors');
    await occurrence(store, host, 'warnings');
    const loaded = holds(store, ERRORS, WARNINGS);

    const added = {
      marked: await marks(store, () => write(files, ADDED, workflows({}))),
      holds: holds(store, ERRORS, WARNINGS),
    };

    const removed = {
      marked: await marks(store, () =>
        write(files, PATH, workflows({ errors: threshold(ERRORS) })),
      ),
      holds: holds(store, ERRORS, WARNINGS),
    };
    // The store parses the replaced file at the next read of its workflows.
    await occurrence(store, host, 'errors');

    expect({
      loaded,
      added,
      removed,
      reloaded: holds(store, ERRORS, WARNINGS),
      unentered: unentered(store),
    }).toEqual({
      loaded: [true, true],
      added: { marked: false, holds: [true, true] },
      removed: { marked: true, holds: [false, false] },
      reloaded: [true, false],
      unentered: {},
    });
    store.dispose();
  });

  it('keeps the entries of a retired instance while a run leases it, and releases them at the update after the run', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const running = (await occurrence(store, host, 'warnings', true))!;

    const leased = {
      marked: await marks(store, () => write(files, PATH, workflows({}))),
      holds: holds(store, WARNINGS),
    };
    running[Symbol.dispose]();
    const ended = holds(store, WARNINGS);
    const next = {
      marked: await marks(store, () => write(files, ADDED, workflows({}))),
      holds: holds(store, WARNINGS),
    };

    expect({ leased, ended, next }).toEqual({
      leased: { marked: true, holds: [true] },
      // The mark runs at a store update, not at the end of the run.
      ended: [true],
      next: { marked: true, holds: [false] },
    });
    store.dispose();
  });

  it('releases no entry that a live owner of a workflow host or a page host holds', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    const engine = createMockDBEngine();
    using workflowHost = new WorkflowRuntimeHost(engine, store);
    using pageHost = new PageRenderHost(store, engine, createMockCommandRunner());
    await occurrence(store, workflowHost, 'errors');
    await occurrence(store, workflowHost, 'warnings');
    (await pageHost.resolve('svc'))[Symbol.dispose]();
    (await pageHost.resolve('base'))[Symbol.dispose]();

    const removedWorkflow = await releasedEntriesHeld(
      store.interning,
      () => write(files, PATH, workflows({ errors: threshold(ERRORS) })),
      collectGarbage,
    );
    await occurrence(store, workflowHost, 'errors');
    (await pageHost.resolve('svc'))[Symbol.dispose]();
    const replacedView = await releasedEntriesHeld(
      store.interning,
      () => write(files, BASE, base('TimeUnix')),
      collectGarbage,
    );

    expect({
      removedWorkflow: removedWorkflow.map((entry) => entry.constructor.name),
      replacedView: replacedView.map((entry) => entry.constructor.name),
      unentered: unentered(store),
    }).toEqual({ removedWorkflow: [], replacedView: [], unentered: {} });
    store.dispose();
  });

  it('keeps no retired entry after its last lease is released, without an update', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    const engine = createMockDBEngine();
    using workflowHost = new WorkflowRuntimeHost(engine, store);
    using pageHost = new PageRenderHost(store, engine, createMockCommandRunner());
    // A function, so that no frame keeps a lease after it returned. It returns
    // the live entries while a run and a mounted frame lease two retired entries.
    const retiredWhileLeased = async (): Promise<number> => {
      const { entries } = await store.listWorkflows(ALL_CATALOG_FILES);
      const entry = entries.find(({ ref }) => ref === `${PATH}#warnings`)!;
      using _workflow = await workflowHost.lease(entry.resolved, entry.path);
      using _page = await pageHost.resolve('svc');
      await write(files, PATH, workflows({}));
      await write(files, BASE, base('TimeUnix'));
      return liveHostEntries();
    };
    const leased = await retiredWhileLeased();
    const released = liveHostEntries();
    // The entry of a failed resolve is retired while the lease of its caller is open.
    for (let index = 0; index < 20; index++) {
      await pageHost.resolve(`missing_${index % 10}`).catch(() => undefined);
    }

    expect({
      retired: leased - released,
      failedResolves: liveHostEntries() - released,
      // The workflow, its view instance and the route on the hosts, and the
      // workflows file and the two view nodes in the store.
    }).toEqual({ retired: 6, failedResolves: 0 });
    store.dispose();
  });

  it('marks a lookup instance while its discovery is pending', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    using host = new ViewLookupHost(store);
    const discovery = Promise.withResolvers<void>();
    const engine = createMockDBEngine({
      discover: async (instance) => {
        await discovery.promise;
        return instance;
      },
    });
    const pending = host.discover(engine, async () =>
      (await store.getViewNode('svc')).unscopedInvocation(),
    );
    await flush();

    // The update retires the view node that the pending instance reads.
    const held = await releasedEntriesHeld(
      store.interning,
      () => write(files, BASE, base('TimeUnix')),
      collectGarbage,
    );
    discovery.resolve();
    const instance = await pending;

    expect({
      held: held.map((entry) => entry.constructor.name),
      lowers: instance.lowered.relations.size,
    }).toEqual({ held: [], lowers: 1 });
    store.dispose();
  });

  it('releases no entry that the prepared form of an instance statement holds, and drops the fragments of an unmarked one', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const { entries } = await store.listWorkflows(ALL_CATALOG_FILES);
    const entry = entries.find(({ ref }) => ref === `${PATH}#errors`)!;
    using lease = await host.lease(entry.resolved, entry.path);
    const dialect = store.dialect.query;
    const emits = detectStepOf(lease.instance, dialect)!.instance(undefined).emits;
    // The emit statements of the kept detection instance, which the mark reaches from the lease.
    const statements =
      emits !== null && 'bound' in emits
        ? emits.bound.prepared.flatMap((emit) =>
            emit.arguments instanceof InstanceStatement ? [emit.arguments] : [],
          )
        : [];
    const engine = createPreparingMockDBEngine(
      new ViewCompiler(
        { ...TEST_COMPILER_DRIVER, queryDialect: dialect },
        discovered(() => NO_INSTALLED_RESOURCES),
      ),
    );
    const root = { timerange: { start: 0, end: 60_000 } };
    const context: DBQueryContext = { ...root, levels: [root] };
    const plans = statements.map(
      (statement) => statement.plan(engine, lease.instance.view, context, {}).plan,
    );
    const sql = plans.map(planSQL);

    let unenteredValues: Record<string, number> = {};
    const held = await releasedEntriesHeld(
      store.interning,
      () => {
        const mark = new RecordingInternedMark(store.interning);
        store.markLiveOwners(mark);
        unenteredValues = mark.unenteredCounts;
        store.interning.release(mark);
      },
      collectGarbage,
    );
    const reused = statements.map(
      (statement, index) =>
        statement.plan(engine, lease.instance.view, context, {}).plan === plans[index],
    );
    // A release that no owner of the statements reaches drops their fragments.
    store.interning.release(store.interning.mark());
    const again = statements.map(
      (statement) => statement.plan(engine, lease.instance.view, context, {}).plan,
    );

    expect({
      prepared: plans.map(
        (plan) => plan instanceof PreparedStatement && plan.kept.table === store.interning,
      ),
      reused,
      preparedAgain: again.map((plan, index) => plan !== plans[index]),
      sql: again.map(planSQL),
      unentered: unenteredValues,
      held: held.map((value) => value.constructor.name),
    }).toEqual({
      prepared: statements.map(() => true),
      reused: statements.map(() => true),
      preparedAgain: statements.map(() => true),
      sql,
      unentered: {},
      held: [],
    });
    store.dispose();
  });

  it('executes and prints a plan whose prepared form was released from its source tree, and prepares the next occurrence again', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const { entries } = await store.listWorkflows(ALL_CATALOG_FILES);
    const entry = entries.find(({ ref }) => ref === `${PATH}#errors`)!;
    using lease = await host.lease(entry.resolved, entry.path);
    const dialect = store.dialect.query;
    const emits = detectStepOf(lease.instance, dialect)!.instance(undefined).emits;
    const statement =
      emits !== null && 'bound' in emits
        ? emits.bound.prepared.flatMap((emit) =>
            emit.arguments instanceof InstanceStatement ? [emit.arguments] : [],
          )[0]!
        : undefined;
    const engine = createPreparingMockDBEngine(
      new ViewCompiler(
        { ...TEST_COMPILER_DRIVER, queryDialect: dialect },
        discovered(() => NO_INSTALLED_RESOURCES),
      ),
    );
    const root = { timerange: { start: 0, end: 60_000 } };
    const context: DBQueryContext = { ...root, levels: [root] };
    const view = lease.instance.view;
    // A run holds the entry of `view` and neither executed nor printed it yet.
    const held = statement!.plan(engine, view, context, {});
    // An occurrence against another view instance replaces the entry and releases it.
    const other = new ViewInstanceNode(view.invocation, null, TEST_NODE_HOST);
    const replacing = statement!.plan(engine, other, context, {});
    const released = held.plan instanceof PreparedStatement && !held.plan.live;
    // The release reaches the statement's current entry.
    const mark = store.interning.mark();
    store.markLiveOwners(mark);
    mark.holder(other);
    store.interning.release(mark);
    const tables = new Map([['__inline_from', Table.fromArrays({ value: [1.5, 2] })]]);
    const rows = async (occurrence: typeof held) =>
      (
        await lastValueFrom(engine.execute(occurrence.plan, { values: occurrence.values, tables }))
      ).toRecords();
    const next = statement!.plan(engine, view, context, {});

    expect({
      replaced: replacing.plan !== held.plan,
      released,
      // The first print of the released plan composes its text from the source tree.
      sql: planSQL(held.plan),
      // Its execution composes the source tree again.
      rows: await rows(held),
      preparedAgain: next.plan !== held.plan && next.plan !== replacing.plan,
      nextSQL: planSQL(next.plan),
      nextRows: await rows(next),
    }).toEqual({
      replaced: true,
      released: true,
      sql: planSQL(replacing.plan),
      rows: await rows(replacing),
      preparedAgain: true,
      nextSQL: planSQL(replacing.plan),
      nextRows: await rows(replacing),
    });
    store.dispose();
  });

  it('marks and releases through the store that owns the table, and not through its shared member', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    await store.listWorkflows(ALL_CATALOG_FILES);
    const entries = store.interning.size;
    const thrown = (call: () => void): boolean => {
      try {
        call();
        return false;
      } catch (error) {
        return error instanceof TypeError;
      }
    };

    expect({
      member: store.shared !== store && store.shared.interning === store.interning,
      release: thrown(() => store.shared.releaseInterned()),
      mark: thrown(() => store.shared.markLiveOwners(store.interning.mark())),
      entries: store.interning.size === entries,
    }).toEqual({ member: true, release: true, mark: true, entries: true });
    store.dispose();
  });

  it('references a host weakly, so a host that is dropped without disposal is collected and counted', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    const engine = createMockDBEngine();
    await collectGarbage();
    const before = undisposedNodeHostCount();
    // A host is counted once it owns a node, so each host discovers an instance.
    await (async () => {
      for (let index = 0; index < 3; index++) {
        await new ViewLookupHost(store).discover(engine, async () =>
          (await store.getViewNode('svc')).unscopedInvocation(),
        );
      }
    })();
    await collectGarbage();

    expect({
      dropped: undisposedNodeHostCount() - before,
      // The update finds the collected hosts, whose instances left without a release.
      marked: await marks(store, () => write(files, ADDED, workflows({}))),
    }).toEqual({ dropped: 3, marked: true });
    store.dispose();
  });
});
