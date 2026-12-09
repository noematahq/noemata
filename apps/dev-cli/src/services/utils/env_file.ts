import path from 'node:path';
import fs from 'node:fs/promises';
import dotenv from 'dotenv';

export class EnvFile {
  private readonly envLocalFile: string;

  constructor(packageRoot: string, overrides?: Record<string, string>) {
    const envFile = path.resolve(packageRoot, '.env');

    this.envLocalFile = path.resolve(packageRoot, '.env.local');

    dotenv.config({ path: envFile, quiet: true, override: true });
    dotenv.config({ path: this.envLocalFile, quiet: true, override: true });

    if (overrides) {
      Object.entries(overrides).forEach(([key, value]) => {
        process.env[key] = value;
      });
    }
  }

  async update(key: string, value: string | undefined): Promise<void> {
    const contents =
      dotenv.config({ path: this.envLocalFile, quiet: true, processEnv: {} }).parsed ?? {};

    delete contents[key];

    const next = Object.entries({
      ...contents,
      [key]: value,
    })
      .map(([key, value]) => [key, value].join('='))
      .join('\n');

    await fs.writeFile(this.envLocalFile, next, 'utf8');

    process.env[key] = value;
  }

  static from(packageRoot: string, overrides?: Record<string, string>) {
    return new EnvFile(packageRoot, overrides);
  }
}
