import { expect, it } from 'vitest';
import { demoClusterName, parsePortBindings } from './cluster.ts';

it('names the cluster after the deployment with hostname characters', () => {
  expect(demoClusterName('noemata_demo_0a1b2c3d')).toBe('noemata-demo-0a1b2c3d');
});

it('collects the host ports of every container, skipping containers without bindings', () => {
  const output = [
    JSON.stringify({
      '30123/tcp': [{ HostIp: '', HostPort: '18123' }],
      '30080/tcp': [{ HostIp: '', HostPort: '18080' }],
    }),
    'null',
    JSON.stringify({ '6443/tcp': [{ HostIp: '0.0.0.0', HostPort: '' }] }),
  ].join('\n');
  expect([...parsePortBindings(output)].sort()).toEqual([18080, 18123]);
});
