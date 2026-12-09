/** Whether a `HEAD` request to `url` returns a 2xx within `timeoutMs`. */
export async function probeHTTP(url: string, timeoutMs = 500): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}
