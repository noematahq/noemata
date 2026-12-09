import type { Logger } from '@noemata/telemetry/logger';

export interface DBServiceResources {
  logger: Logger;
}

export interface DBServiceGroup {
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  destroy(): Promise<void>;
}
