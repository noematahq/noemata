import { execFile } from 'node:child_process';

/** Run a command and resolve with its stdout (or stderr when stdout is empty). Rejects on a non-zero exit or timeout. */
export function execCommand(command: string, args: string[], timeoutMs = 5_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout || stderr);
    });
  });
}

/** The first `x.y[.z]` in the output of `<binary> <flag>`, or `undefined` when the command fails. */
export async function getBinaryVersion(
  binary: string,
  flag = '--version',
): Promise<string | undefined> {
  try {
    const output = await execCommand(binary, [flag]);
    const match = /(\d+\.\d+(?:\.\d+)?)/.exec(output);
    return match?.[1];
  } catch {
    return undefined;
  }
}
