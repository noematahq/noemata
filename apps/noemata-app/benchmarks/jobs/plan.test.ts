import { describe, expect, it } from 'vitest';
import { batchJob, measurementPlan, validateJob } from './plan.ts';
import type { BenchmarkJob } from './types.ts';

const job: BenchmarkJob = {
  job_id: 'bench-test',
  project: 'project-test',
  region: 'europe-west4',
  zone: 'europe-west4-a',
  bucket: 'bench-results',
  service_account: 'bench@project-test.iam.gserviceaccount.com',
  os_image: 'projects/batch-custom-image/global/images/batch-debian-12-official-20261110-00-p01',
  node_version: '26.13.1',
  pnpm_version: '11.5.0',
  max_duration_seconds: 7200,
  ticks: 600,
  repeats: 2,
  pacing_ms: 50,
  fixture_archive: 'fixtures.tgz',
  revisions: ['main', 'tip'].map((name) => ({
    name,
    commit: 'a'.repeat(40),
    harness_archive: `${name}.tgz`,
  })),
};

describe('unattended benchmark plan', () => {
  it('alternates revisions and separates diagnostic runs', () => {
    expect(measurementPlan(job).map((r) => `${r.revision}/${r.label}`)).toEqual([
      'main/both-1',
      'tip/both-1',
      'main/none-1',
      'tip/none-1',
      'tip/none-2',
      'main/none-2',
      'tip/both-2',
      'main/both-2',
      'main/diagnostic-none',
      'main/diagnostic-both',
      'tip/diagnostic-none',
      'tip/diagnostic-both',
    ]);
  });
  it('bounds retries and keeps both revisions on one VM', () => {
    const batch = batchJob(job, 'echo done', 'a'.repeat(64));
    expect(batch.taskGroups[0]).toMatchObject({
      taskCount: 1,
      parallelism: 1,
      taskCountPerNode: 1,
      taskSpec: {
        maxRunDuration: '7200s',
        maxRetryCount: 1,
        computeResource: { cpuMilli: 4000, memoryMib: 15000 },
      },
    });
    expect(batch.allocationPolicy.instances[0].policy).toMatchObject({
      machineType: 'n2-standard-4',
      provisioningModel: 'SPOT',
    });
  });
  it('rejects path injection, unpinned revisions and unbounded work', () => {
    for (const patch of [
      { job_id: '../oops' },
      { ticks: 20 },
      { max_duration_seconds: 999999 },
      { revisions: [{ ...job.revisions[0], commit: 'main' }, job.revisions[1]] },
      { revisions: [job.revisions[0], job.revisions[0]] },
      { node_version: 'latest' },
    ]) {
      expect(() => validateJob({ ...job, ...patch })).toThrow();
    }
  });
});
