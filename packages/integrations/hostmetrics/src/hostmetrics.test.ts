import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  makeTestContributeContext,
  type TestContributeContextHandle,
} from '@noemata/integration-sdk/testing';
import { requireDefinition } from '@noemata/integration-sdk/testing';
import type { IntegrationContext } from '@noemata/integration-sdk';
import { readShippedIntegration } from '@noemata/integration-testing/shipped_manifest.ts';
import definition from './index.ts';
import type { HostmetricsSettings } from './settings.ts';

const hostmetricsIntegration = requireDefinition(definition);

describe.each<IntegrationContext['platform']>(['darwin', 'linux', 'win32'])(
  'hostmetricsIntegration (%s)',
  (platform) => {
    let handle: TestContributeContextHandle<HostmetricsSettings>;

    beforeEach(() => {
      handle = makeTestContributeContext({ platform });
    });
    afterEach(() => handle.cleanup());

    it('always reports available', async () => {
      const result = await hostmetricsIntegration.probe(handle.ctx);
      expect(result.available).toBe(true);
      expect(result.detail).toContain(platform);
    });

    it('emits host_metrics/hostmetrics with the full scraper set including processes + process', async () => {
      const detection = await hostmetricsIntegration.probe(handle.ctx);
      const contribution = await hostmetricsIntegration.contribute(detection, handle.ctx);
      const receiver = contribution.collector?.receivers?.[
        'host_metrics/hostmetrics'
      ] as ScraperSet;
      expect(Object.keys(receiver.scrapers).sort()).toEqual([
        'cpu',
        'disk',
        'filesystem',
        'load',
        'memory',
        'network',
        'paging',
        'process',
        'processes',
        'system',
      ]);
      expect(receiver.scrapers.process).toMatchObject({
        mute_process_all_errors: true,
        metrics: {
          'process.open_file_descriptors': { enabled: true },
          'process.threads': { enabled: true },
        },
      });
      expect(enabledMetricNames(receiver)).toEqual({
        cpu: ['system.cpu.frequency', 'system.cpu.logical.count', 'system.cpu.physical.count'],
        memory: [
          'system.linux.memory.available',
          'system.linux.memory.dirty',
          'system.memory.linux.hugepages.limit',
          'system.memory.linux.hugepages.page_size',
          'system.memory.linux.hugepages.reserved',
          'system.memory.linux.hugepages.surplus',
          'system.memory.linux.hugepages.usage',
          'system.memory.linux.shared',
          'system.memory.page_size',
        ],
        network: ['system.network.conntrack.count', 'system.network.conntrack.max'],
        process: ['process.open_file_descriptors', 'process.threads'],
      });
      expect(contribution.collector?.pipelines).toEqual({
        metrics: { receivers: ['host_metrics/hostmetrics'] },
      });
      // Shared `resource_detection` sets `host.name`; host views query resources
      // without `service.name`. This integration adds no resource processor.
      expect(contribution.collector?.processors).toBeUndefined();
    });

    it('excludes configured pseudo-filesystem types', async () => {
      const detection = await hostmetricsIntegration.probe(handle.ctx);
      const contribution = await hostmetricsIntegration.contribute(detection, handle.ctx);
      const receiver = contribution.collector?.receivers?.[
        'host_metrics/hostmetrics'
      ] as ScraperSet;
      const filesystem = receiver.scrapers.filesystem as {
        exclude_fs_types?: { match_type: string; fs_types: string[] };
      };
      expect(filesystem.exclude_fs_types?.match_type).toBe('strict');
      // `include_virtual_filesystems` does not cover these macOS and Linux types.
      expect(filesystem.exclude_fs_types?.fs_types).toEqual(
        expect.arrayContaining(['autofs', 'devfs', 'overlay', 'tmpfs', 'squashfs']),
      );
    });

    it('adds a regex include filter when processNames are provided in meta', async () => {
      const detection = {
        available: true,
        detail: `${platform} test`,
        meta: { processNames: ['node', 'vitest'] },
      };
      const contribution = await hostmetricsIntegration.contribute(detection, handle.ctx);
      const receiver = contribution.collector?.receivers?.['host_metrics/hostmetrics'] as {
        scrapers: { process: { include?: { names: string[]; match_type: string } } };
      };
      expect(receiver.scrapers.process.include).toEqual({
        match_type: 'regexp',
        names: ['node.*', 'vitest.*'],
      });
    });

    it('drops a metric group the project turns off, and adds the one it opts into', async () => {
      handle = makeTestContributeContext({
        platform,
        settings: {
          metrics: { hugepages: false, conntrack: false, process_details: true },
        },
      });
      const detection = await hostmetricsIntegration.probe(handle.ctx);
      const contribution = await hostmetricsIntegration.contribute(detection, handle.ctx);
      const receiver = contribution.collector?.receivers?.[
        'host_metrics/hostmetrics'
      ] as ScraperSet;
      expect(enabledMetricNames(receiver)).toEqual({
        cpu: ['system.cpu.frequency', 'system.cpu.logical.count', 'system.cpu.physical.count'],
        memory: [
          'system.linux.memory.available',
          'system.linux.memory.dirty',
          'system.memory.linux.shared',
          'system.memory.page_size',
        ],
        process: [
          'process.context_switches',
          'process.disk.operations',
          'process.handles',
          'process.open_file_descriptors',
          'process.paging.faults',
          'process.signals_pending',
          'process.threads',
          'process.uptime',
        ],
      });
    });

    it('runs only the scrapers the project keeps, at its collection interval', async () => {
      handle = makeTestContributeContext({
        platform,
        settings: {
          receiver: {
            enabled: true,
            collection_interval: '2d',
            scrapers: { process: false, network: false, paging: false },
          },
        },
      });
      const detection = await hostmetricsIntegration.probe(handle.ctx);
      const contribution = await hostmetricsIntegration.contribute(detection, handle.ctx);
      const receiver = contribution.collector?.receivers?.['host_metrics/hostmetrics'] as {
        collection_interval: string;
      } & ScraperSet;
      expect({
        interval: receiver.collection_interval,
        scrapers: Object.keys(receiver.scrapers).sort(),
      }).toEqual({
        interval: '48h',
        scrapers: ['cpu', 'disk', 'filesystem', 'load', 'memory', 'processes', 'system'],
      });
    });

    it.each<[string, HostmetricsSettings]>([
      ['the receiver is disabled', { receiver: { enabled: false } }],
      [
        'every scraper is off',
        {
          receiver: {
            enabled: true,
            scrapers: {
              cpu: false,
              memory: false,
              disk: false,
              filesystem: false,
              network: false,
              load: false,
              paging: false,
              processes: false,
              system: false,
              process: false,
            },
          },
        },
      ],
    ])('contributes nothing when %s', async (_, settings) => {
      handle = makeTestContributeContext({ platform, settings });
      const detection = await hostmetricsIntegration.probe(handle.ctx);
      expect(await hostmetricsIntegration.contribute(detection, handle.ctx)).toEqual({});
    });

    it('does not add a frame pack', async () => {
      const { manifest } = await readShippedIntegration('hostmetrics');
      expect(manifest.frames).toBeNull();
    });
  },
);

interface ScraperSet {
  scrapers: Record<string, { metrics?: Record<string, { enabled: boolean }> }>;
}

/** Sorted enabled metric names per scraper; a scraper enabling none is omitted. */
function enabledMetricNames(receiver: ScraperSet): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(receiver.scrapers)
      .map(([scraper, config]) => [
        scraper,
        Object.entries(config.metrics ?? {})
          .filter(([, { enabled }]) => enabled)
          .map(([name]) => name)
          .sort(),
      ])
      .filter(([, names]) => names.length > 0),
  );
}
