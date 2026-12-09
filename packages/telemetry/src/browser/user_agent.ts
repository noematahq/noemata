export interface UserAgentInfo {
  browserName: string | undefined;
  browserVersion: string | undefined;
  osName: string | undefined;
}

/**
 * Extract browser name, browser version, and OS name from the user agent
 * string. Uses `navigator.userAgentData` when available (Chromium 90+),
 * falling back to regex matching on `navigator.userAgent`.
 *
 * No external dependency. Covers the four major desktop/mobile engines;
 * unrecognised strings yield `undefined` fields rather than guessing.
 */
export function parseUserAgent(): UserAgentInfo {
  if (typeof navigator === 'undefined') {
    return { browserName: undefined, browserVersion: undefined, osName: undefined };
  }

  const uad = (navigator as unknown as { userAgentData?: NavigatorUAData }).userAgentData;
  if (uad) {
    return {
      browserName: brandName(uad.brands),
      browserVersion: brandVersion(uad.brands),
      osName: uad.platform || undefined,
    };
  }

  const ua = navigator.userAgent;
  return {
    browserName: parseBrowserName(ua),
    browserVersion: parseBrowserVersion(ua),
    osName: parseOSName(ua),
  };
}

interface NavigatorUABrand {
  brand: string;
  version: string;
}

interface NavigatorUAData {
  brands: NavigatorUABrand[];
  platform: string;
}

const BRAND_PRIORITY = ['Google Chrome', 'Microsoft Edge', 'Opera', 'Brave', 'Chromium'];

function brandName(brands: NavigatorUABrand[]): string | undefined {
  for (const preferred of BRAND_PRIORITY) {
    const found = brands.find((b) => b.brand === preferred);
    if (found) {
      return found.brand;
    }
  }
  const real = brands.find((b) => !b.brand.includes('Not'));
  return real?.brand;
}

function brandVersion(brands: NavigatorUABrand[]): string | undefined {
  const name = brandName(brands);
  return brands.find((b) => b.brand === name)?.version;
}

function parseBrowserName(ua: string): string | undefined {
  if (/Edg\//.test(ua)) {
    return 'Edge';
  }
  if (/OPR\//.test(ua)) {
    return 'Opera';
  }
  if (/Chrome\//.test(ua) && !/Chromium\//.test(ua)) {
    return 'Chrome';
  }
  if (/Chromium\//.test(ua)) {
    return 'Chromium';
  }
  if (/Firefox\//.test(ua)) {
    return 'Firefox';
  }
  if (/Safari\//.test(ua) && /Version\//.test(ua)) {
    return 'Safari';
  }
  return undefined;
}

function parseBrowserVersion(ua: string): string | undefined {
  const patterns: Array<[RegExp, string]> = [
    [/Edg\/([\d.]+)/, 'Edge'],
    [/OPR\/([\d.]+)/, 'Opera'],
    [/Chrome\/([\d.]+)/, 'Chrome'],
    [/Chromium\/([\d.]+)/, 'Chromium'],
    [/Firefox\/([\d.]+)/, 'Firefox'],
    [/Version\/([\d.]+).*Safari/, 'Safari'],
  ];
  const name = parseBrowserName(ua);
  for (const [regex, browser] of patterns) {
    if (browser === name || (name === 'Chrome' && browser === 'Chrome')) {
      const match = regex.exec(ua);
      if (match) {
        return match[1];
      }
    }
  }
  return undefined;
}

function parseOSName(ua: string): string | undefined {
  if (/Windows/.test(ua)) {
    return 'Windows';
  }
  if (/Mac OS X|Macintosh/.test(ua)) {
    return 'macOS';
  }
  if (/CrOS/.test(ua)) {
    return 'Chrome OS';
  }
  if (/Android/.test(ua)) {
    return 'Android';
  }
  if (/iPhone|iPad|iPod/.test(ua)) {
    return 'iOS';
  }
  if (/Linux/.test(ua)) {
    return 'Linux';
  }
  return undefined;
}
