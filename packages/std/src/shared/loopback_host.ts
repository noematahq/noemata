/** Recognize URL-normalized localhost and loopback literals; excludes mapped IPv6 addresses. */
export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    hostname === '::1' ||
    (/^127(?:\.[0-9]{1,3}){3}$/.test(hostname) &&
      hostname.split('.').every((part) => Number(part) <= 255))
  );
}
