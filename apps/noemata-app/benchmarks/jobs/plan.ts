import assert from 'node:assert/strict';
import type { BenchmarkJob } from './types.ts';

export function validateJob(job: BenchmarkJob): void {
  for (const value of [job.job_id, job.project, job.region, job.zone, job.bucket]) {
    assert.match(value, /^[a-z][a-z0-9-]{2,62}$/);
  }
  assert.match(job.service_account, /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/);
  assert.match(
    job.os_image,
    /^projects\/batch-custom-image\/global\/images\/batch-debian-[a-z0-9-]+$/,
  );
  assert(job.zone.startsWith(`${job.region}-`));
  for (const version of [job.node_version, job.pnpm_version]) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
  }
  for (const [value, min, max] of [
    [job.ticks, 21, 600],
    [job.repeats, 1, 5],
    [job.max_duration_seconds, 300, 21600],
    [job.pacing_ms, 0, 1000],
  ]) {
    assert(Number.isInteger(value) && value >= min && value <= max);
  }
  assert.equal(job.revisions.length, 2, 'A comparison requires exactly two revisions');
  assert.equal(new Set(job.revisions.map((r) => r.name)).size, 2);
  for (const revision of job.revisions) {
    assert.match(revision.name, /^[a-z][a-z0-9-]{0,30}$/);
    assert.match(revision.commit, /^[a-f0-9]{40}$/);
  }
}

export function measurementPlan(job: BenchmarkJob) {
  const runs: { revision: string; mode: string; label: string; diagnostic: boolean }[] = [];
  for (let repeat = 0; repeat < job.repeats; repeat++) {
    const revisions = repeat % 2 ? job.revisions.toReversed() : job.revisions;
    for (const mode of repeat % 2 ? ['none', 'both'] : ['both', 'none']) {
      for (const revision of revisions) {
        runs.push({
          revision: revision.name,
          mode,
          label: `${mode}-${repeat + 1}`,
          diagnostic: false,
        });
      }
    }
  }
  for (const revision of job.revisions) {
    for (const mode of ['none', 'both']) {
      runs.push({ revision: revision.name, mode, label: `diagnostic-${mode}`, diagnostic: true });
    }
  }
  return runs;
}

/** Batch owns VM deletion; retries restart the complete comparison on one host. */
export function batchJob(job: BenchmarkJob, bootstrap: string, inputHash: string) {
  validateJob(job);
  assert.match(inputHash, /^[a-f0-9]{64}$/);
  return {
    taskGroups: [
      {
        taskCount: 1,
        parallelism: 1,
        taskCountPerNode: 1,
        taskSpec: {
          runnables: [{ script: { text: bootstrap } }],
          environment: {
            variables: {
              BENCH_INPUT: `gs://${job.bucket}/jobs/${job.job_id}/input.tgz`,
              BENCH_INPUT_SHA256: inputHash,
              BENCH_DESTINATION: `gs://${job.bucket}/jobs/${job.job_id}`,
              BENCH_NODE_VERSION: job.node_version,
              BENCH_PNPM_VERSION: job.pnpm_version,
            },
          },
          computeResource: { cpuMilli: 4000, memoryMib: 15000 },
          maxRunDuration: `${job.max_duration_seconds}s`,
          maxRetryCount: 1,
        },
      },
    ],
    allocationPolicy: {
      location: { allowedLocations: [`zones/${job.zone}`] },
      instances: [
        {
          policy: {
            machineType: 'n2-standard-4',
            minCpuPlatform: 'Intel Cascade Lake',
            provisioningModel: 'SPOT',
            bootDisk: { sizeGb: 100, type: 'pd-balanced', image: job.os_image },
          },
        },
      ],
      serviceAccount: { email: job.service_account },
      labels: { purpose: 'workflow-benchmark' },
    },
    labels: { purpose: 'workflow-benchmark' },
    logsPolicy: { destination: 'CLOUD_LOGGING' },
  };
}
