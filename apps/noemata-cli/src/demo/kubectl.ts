import { execa } from 'execa';
import { runTool } from './tool_output.ts';

/** A `kubectl` bound to a demo cluster's kubeconfig. */
export class DemoKubectl {
  private readonly binary: string;
  private readonly kubeconfig: string;
  private readonly logFile: string | null;

  /** {@link run} appends to `logFile`, or prints on the terminal when it is `null`. */
  constructor(binary: string, kubeconfig: string, logFile: string | null) {
    this.binary = binary;
    this.kubeconfig = kubeconfig;
    this.logFile = logFile;
  }

  /** Runs kubectl with the given arguments and `input` on its stdin. */
  run(args: string[], input?: string): Promise<void> {
    return runTool({
      binary: this.binary,
      args,
      step: `kubectl ${args.slice(0, 2).join(' ')} failed`,
      logFile: this.logFile,
      env: { KUBECONFIG: this.kubeconfig },
      input,
    });
  }

  /** Runs kubectl and returns its stdout. */
  async capture(args: string[]): Promise<string> {
    const { stdout } = await execa(this.binary, args, {
      env: { KUBECONFIG: this.kubeconfig },
    });
    return stdout;
  }

  /** Creates the namespace when it does not exist. */
  ensureNamespace(name: string): Promise<void> {
    return this.run(
      ['apply', '-f', '-'],
      `apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ${name}\n`,
    );
  }
}
