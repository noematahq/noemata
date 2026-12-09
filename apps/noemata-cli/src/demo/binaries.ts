import fsp from 'node:fs/promises';
import path from 'node:path';
import { downloadBinary } from '../services/binary_install.ts';
import { NOEMATA_BIN_DIR } from '../services/process/bin_dir.ts';
import { findBinary } from '../services/process/find_binary.ts';
import { ServiceUnsupportedError } from '../services/service_start.ts';

/** macOS architecture names used by the k3d and kubectl release URLs. */
export type DemoBinaryArch = 'arm64' | 'amd64';

interface PinnedBinary {
  readonly name: string;
  readonly version: string;
  readonly url: (arch: DemoBinaryArch) => string;
  /** The published SHA-256 of each darwin build. Update the version and both digests together. */
  readonly sha256: Record<DemoBinaryArch, string>;
}

/** k3d creates the cluster; its default k3s image runs Kubernetes 1.35. */
const K3D: PinnedBinary = {
  name: 'k3d',
  version: 'v5.9.0',
  url: (arch) => `https://github.com/k3d-io/k3d/releases/download/v5.9.0/k3d-darwin-${arch}`,
  sha256: {
    arm64: 'fe106541d5d0a3f18debcd4d432a16f8c0ce3e6ddc06f8fbb6f696a122313e00',
    amd64: 'b4aabc37534f95b9c764e7823f2df923f50d57600837aa60a06266cce47db732',
  },
};

/** kubectl applies the manifests; 1.36 is within the supported skew of the k3s version above. */
const KUBECTL: PinnedBinary = {
  name: 'kubectl',
  version: 'v1.36.1',
  url: (arch) => `https://dl.k8s.io/release/v1.36.1/bin/darwin/${arch}/kubectl`,
  sha256: {
    arm64: '9092778abaef3079449da4cd70ded0e4be112480c93efcdeace3155968d1d133',
    amd64: 'b4973e90ebb00537d735b63d6f8293c1959156e6ff435f6a43c08aeaa1a2e7d7',
  },
};

/**
 * Returns the release architecture for a supported macOS host. `noemata demo`
 * requires Docker Desktop, which runs the cluster.
 */
export function demoBinaryArch(platform: NodeJS.Platform, arch: string): DemoBinaryArch {
  if (platform !== 'darwin') {
    throw new ServiceUnsupportedError(
      `\`noemata demo\` runs on macOS with Docker Desktop; ${platform} is not supported.`,
    );
  }
  switch (arch) {
    case 'arm64':
      return 'arm64';
    case 'x64':
      return 'amd64';
    default:
      throw new ServiceUnsupportedError(`\`noemata demo\` is not supported on ${arch}.`);
  }
}

/** The absolute path of `k3d`, downloaded into `~/.noemata/bin` when neither it nor `$PATH` has one. */
export function ensureK3d(): Promise<string> {
  return ensurePinnedBinary(K3D);
}

/** The absolute path of `kubectl`, downloaded into `~/.noemata/bin` when neither it nor `$PATH` has one. */
export function ensureKubectl(): Promise<string> {
  return ensurePinnedBinary(KUBECTL);
}

async function ensurePinnedBinary(binary: PinnedBinary): Promise<string> {
  const found = await findBinary(binary.name);
  if (found) {
    return found;
  }
  const arch = demoBinaryArch(process.platform, process.arch);
  const destBinary = path.join(NOEMATA_BIN_DIR, binary.name);
  await fsp.mkdir(NOEMATA_BIN_DIR, { recursive: true });
  await downloadBinary({ url: binary.url(arch), destBinary, sha256: binary.sha256[arch] });
  return destBinary;
}
