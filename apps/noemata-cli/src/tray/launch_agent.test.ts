import { describe, expect, it } from 'vitest';
import { renderLaunchAgent } from './launch_agent.ts';

describe('renderLaunchAgent', () => {
  it('renders a login agent that restarts only after a failed exit', () => {
    expect(
      renderLaunchAgent({
        label: 'sh.noemata.tray',
        program: '/Users/me/a&b/Noemata.app/Contents/MacOS/Noemata',
      }),
    ).toMatchInlineSnapshot(`
      "<?xml version="1.0" encoding="UTF-8"?>
      <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
      <plist version="1.0">
      <dict>
        <key>Label</key>
        <string>sh.noemata.tray</string>
        <key>Program</key>
        <string>/Users/me/a&amp;b/Noemata.app/Contents/MacOS/Noemata</string>
        <key>RunAtLoad</key>
        <true/>
        <key>KeepAlive</key>
        <dict>
          <key>SuccessfulExit</key>
          <false/>
        </dict>
        <key>ProcessType</key>
        <string>Interactive</string>
      </dict>
      </plist>
      "
    `);
  });
});
