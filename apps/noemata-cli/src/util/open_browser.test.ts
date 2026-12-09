import { describe, expect, it } from 'vitest';
import { browserOpenCommand } from './open_browser.ts';

describe('browserOpenCommand', () => {
  it('uses `open` on macOS', () => {
    expect(browserOpenCommand('darwin', 'https://localhost:3000')).toEqual({
      command: 'open',
      args: ['https://localhost:3000'],
    });
  });

  it('uses `cmd /c start "" <url>` on Windows (empty title guards `&`)', () => {
    expect(browserOpenCommand('win32', 'http://localhost:3000?a=1&b=2')).toEqual({
      command: 'cmd',
      args: ['/c', 'start', '', 'http://localhost:3000?a=1&b=2'],
    });
  });

  it('falls back to `xdg-open` on Linux', () => {
    expect(browserOpenCommand('linux', 'http://localhost:3000')).toEqual({
      command: 'xdg-open',
      args: ['http://localhost:3000'],
    });
  });
});
