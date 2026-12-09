import type { RunOptionConfig } from './types.ts';

interface PrintHelpOptions {
  usage?: string;
  description?: string;
  options: Record<string, RunOptionConfig>;
}

export function printHelp({ usage, description, options }: PrintHelpOptions): void {
  const lines: string[] = [];
  if (usage) {
    lines.push(`Usage: ${usage}`);
  }
  if (description) {
    if (lines.length > 0) {
      lines.push('');
    }
    lines.push(description);
  }

  const rendered = renderOptions(options);
  if (rendered.length > 0) {
    if (lines.length > 0) {
      lines.push('');
    }
    lines.push('Options:');
    lines.push(...rendered);
  }

  process.stdout.write(`${lines.join('\n')}\n`);
}

function renderOptions(options: Record<string, RunOptionConfig>): string[] {
  const entries = Object.entries(options);
  if (entries.length === 0) {
    return [];
  }

  const formatted = entries.map(([name, opt]) => {
    const short = opt.short ? `-${opt.short}, ` : '    ';
    const value = opt.type === 'string' ? ' <value>' : '';
    return {
      flag: `  ${short}--${name}${value}`,
      description: opt.description ?? '',
    };
  });

  const width = Math.max(...formatted.map((f) => f.flag.length));

  return formatted.map(({ flag, description }) =>
    description ? `${flag.padEnd(width)}  ${description}` : flag,
  );
}
