import { FILE_STORE_SCHEMA_PATH_PREFIX } from '@noemata/cwd/file_store/areas';
import {
  FileNotFoundError,
  StaleContentError,
  textContents,
  withHash,
} from '@noemata/cwd/file_system';
import { FileStoreNotInitializedError } from '@noemata/cwd/file_store';
import type { WorkingDirectory } from '@noemata/cwd/working_directory';
import { sleep } from '@noemata/std/abort.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { safeJSONParse } from '@noemata/std/safe_json_parse.ts';
import type { Logger } from '@noemata/telemetry/logger';

/** What a binary's DDL would leave behind — see `ClickHouseFileStoreClient.schemaTarget`. */
export interface FileStoreSchemaTarget {
  /** Ordered: a deployment never moves backwards. */
  version: number;
  /** Unordered: area policy (retention, indexing); any difference re-applies. */
  fingerprint: string;
}

/** Where the deployment records the schema its tables carry. */
export const FILE_STORE_SCHEMA_MARKER_PATH = `${FILE_STORE_SCHEMA_PATH_PREFIX}file_store.json`;

const MARKER_FORMAT = 1;

/** The marker on disk — snake_case like every machine-written file. */
interface SchemaMarkerFile {
  format: number;
  version: number;
  fingerprint: string;
  applied_at: string;
  applied_by: string;
}

/**
 * How the upgrade ended for this instance. External variant:
 * - `current` — the marker already matched; nothing was applied.
 * - `applied` — this instance won the claim and applied the DDL.
 * - `outdated` — the deployment's schema is newer than this binary's target;
 *   nothing was applied, and the caller must not write the store's areas.
 */
export type FileStoreSchemaUpgradeOutcome =
  { current: {} } | { applied: {} } | { outdated: { applied: number } };

/**
 * What the marker says about the tables, read without applying anything:
 * - `current` — the marker matches `target`.
 * - `missing` — no marker, or no tables at all; `noemata init` has not applied the schema.
 * - `stale` — the marker names an older version or another area policy;
 *   `noemata config` applies the current schema.
 * - `outdated` — the marker is newer than this binary's target.
 */
export type FileStoreSchemaStatus =
  | { current: {} }
  | { missing: {} }
  | { stale: { applied: { version: number; fingerprint: string } } }
  | { outdated: { applied: number } };

/** Reads the marker and compares it to `target`; the server checks the schema this way and never applies DDL itself. */
export async function readFileStoreSchemaStatus(
  wd: WorkingDirectory,
  target: FileStoreSchemaTarget,
  signal: AbortSignal,
): Promise<FileStoreSchemaStatus> {
  const marker = await readMarker(wd, signal);
  const settled = settledOutcome(marker, target);
  if (settled !== null) {
    return 'outdated' in settled ? settled : { current: {} };
  }
  if (!marker?.file) {
    return { missing: {} };
  }
  return {
    stale: { applied: { version: marker.file.version, fingerprint: marker.file.fingerprint } },
  };
}

export interface UpgradeFileStoreSchemaOptions {
  /** The deployment's file-store working directory — where the marker lives. */
  wd: WorkingDirectory;
  target: FileStoreSchemaTarget;
  /** The DDL. Idempotent: a claim winner that dies mid-way is simply replayed by the next. */
  apply: () => Promise<void>;
  coordinator: Coordinator;
  /** This instance's identity, recorded in the marker and the claim. */
  holder: string;
  logger: Logger;
  /** The caller's lifetime; a waiting instance stops waiting when it ends. */
  signal: AbortSignal;
  /** How long a waiting instance sleeps between marker reads. */
  waitMs: number;
}

/** Long enough for the DDL; short enough that a winner that died frees the claim within a boot. */
const UPGRADE_CLAIM_TTL_MS = 5 * 60_000;

/**
 * Bring a deployment's file store schema to `target`, coordinated across
 * every instance that boots on it.
 *
 * The marker file records the version and area fingerprint the tables carry.
 * An instance whose target matches is done. One whose target is newer (or
 * whose area policy differs) claims `schema-upgrade:<target>` through the
 * coordinator: the winner applies the DDL and writes the marker; every other
 * instance waits on the marker and returns once it matches. An instance
 * whose binary is *older* than the marker never applies anything — a
 * downgrade has no DDL — and reports `outdated`, so its caller leaves the
 * store's areas alone; a marker in a format this binary does not know is
 * treated the same way, since only a newer binary writes one.
 *
 * A store without tables has no marker, so the first initialization applies
 * exactly like a version bump does. Writes go through the marker's CAS: a
 * lost race re-reads, and almost always finds the other writer's marker
 * current. A failed `apply` propagates to the caller.
 */
export async function upgradeFileStoreSchema(
  options: UpgradeFileStoreSchemaOptions,
): Promise<FileStoreSchemaUpgradeOutcome> {
  const { wd, target, coordinator, holder, logger, signal, waitMs } = options;
  const claimKey = `schema-upgrade:${target.version}:${target.fingerprint}`;
  let waiting = false;
  for (;;) {
    signal.throwIfAborted();
    const settled = settledOutcome(await readMarker(wd, signal), target);
    if (settled) {
      return settled;
    }
    const claim = await coordinator.claim(claimKey, holder, {
      ttlMs: UPGRADE_CLAIM_TTL_MS,
      signal,
    });
    if ('won' in claim) {
      try {
        // Re-read under the claim: the previous winner writes its marker
        // before handing the claim back, so a claimant that read the marker
        // just before that write sees it here instead of applying again.
        const marker = await readMarker(wd, signal);
        const alreadySettled = settledOutcome(marker, target);
        if (alreadySettled) {
          return alreadySettled;
        }
        logger.info(
          `Applying file store schema ${target.version}/${target.fingerprint}` +
            (marker?.file ? ` over ${marker.file.version}/${marker.file.fingerprint}` : ''),
        );
        await options.apply();
        const written = await writeMarker(
          wd,
          marker?.hash ?? null,
          {
            format: MARKER_FORMAT,
            version: target.version,
            fingerprint: target.fingerprint,
            applied_at: new Date().toISOString(),
            applied_by: holder,
          },
          signal,
        );
        if (written) {
          return { applied: {} };
        }
        // Another writer landed first; the re-read decides.
      } finally {
        // The marker is the durable record; the claim only picks the applier.
        // Handed back without the lifetime and without surfacing a failure:
        // the try's outcome is what matters, and a claim that stays held
        // costs the next instance one TTL, never correctness.
        await coordinator.unclaim(claimKey, holder, null).catch(() => {});
      }
      continue;
    }
    if (!waiting) {
      waiting = true;
      logger.info(
        `Waiting for file store schema ${target.version}/${target.fingerprint}, being applied by ${claim.lost.current ?? 'another instance'}`,
      );
    }
    await sleep(waitMs, signal);
  }
}

/**
 * The marker as read: `file` when this binary can read it, `newer` when it
 * was written at a later format (only a newer binary does that), `null` for
 * torn or foreign content, which the next write replaces.
 */
interface ReadMarker {
  file: SchemaMarkerFile | null;
  newer: { format: number } | null;
  hash: string;
}

/** What a marker settles without applying anything — `current` or `outdated` — or `null` when the DDL is owed. */
function settledOutcome(
  marker: ReadMarker | null,
  target: FileStoreSchemaTarget,
): FileStoreSchemaUpgradeOutcome | null {
  if (marker?.newer) {
    return { outdated: { applied: marker.newer.format } };
  }
  if (!marker?.file) {
    return null;
  }
  if (marker.file.version > target.version) {
    return { outdated: { applied: marker.file.version } };
  }
  if (marker.file.version === target.version && marker.file.fingerprint === target.fingerprint) {
    return { current: {} };
  }
  return null;
}

async function readMarker(wd: WorkingDirectory, signal: AbortSignal): Promise<ReadMarker | null> {
  let read;
  try {
    read = await wd.read({ path: FILE_STORE_SCHEMA_MARKER_PATH }, signal);
  } catch (error) {
    // No marker file, or no tables to hold one: both mean nothing was applied.
    if (FileNotFoundError.is(error) || FileStoreNotInitializedError.is(error)) {
      return null;
    }
    throw error;
  }
  const parsed = safeJSONParse(textContents(read.contents));
  if (!isPlainObject(parsed) || typeof parsed.format !== 'number') {
    return { file: null, newer: null, hash: read.hash };
  }
  if (parsed.format > MARKER_FORMAT) {
    return { file: null, newer: { format: parsed.format }, hash: read.hash };
  }
  return {
    file: parsed.format === MARKER_FORMAT ? (parsed as unknown as SchemaMarkerFile) : null,
    newer: null,
    hash: read.hash,
  };
}

/** `false` when the CAS lost — the caller re-reads rather than retrying blindly. */
async function writeMarker(
  wd: WorkingDirectory,
  ifMatch: string | null,
  marker: SchemaMarkerFile,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    await wd.write(
      withHash({
        path: FILE_STORE_SCHEMA_MARKER_PATH,
        contents: { string: `${JSON.stringify(marker, null, 2)}\n` },
        condition: ifMatch === null ? { ifAbsent: {} } : { ifMatch },
      }),
      signal,
    );
    return true;
  } catch (error) {
    if (StaleContentError.is(error)) {
      return false;
    }
    throw error;
  }
}
