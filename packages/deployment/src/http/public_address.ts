import { BlockList, isIP } from 'node:net';

// Conservative exclusions from IANA special-purpose IPv4/IPv6 registries.
// https://www.iana.org/assignments/iana-ipv6-special-registry/
// https://www.iana.org/assignments/iana-ipv4-special-registry/
const denied = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  denied.addSubnet(address, prefix, 'ipv4');
}
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  denied.addSubnet(address, prefix, 'ipv6');
}

/** Conservative public-unicast policy; excludes special-use and translation/tunnel ranges. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !denied.check(address, 'ipv4');
    case 6:
      return globalIPv6.check(address, 'ipv6') && !denied.check(address, 'ipv6');
    default:
      return false;
  }
}
