export interface LogRecord {
  eventName?: string;
  attributes?: {
    key: string;
    value: { stringValue?: string; intValue?: string; doubleValue?: number };
  }[];
}

export interface LogEnvelope {
  resourceLogs?: { scopeLogs?: { logRecords?: LogRecord[] }[] }[];
}

export interface WorkerInfo {
  workerId: string;
  title: string;
}

export interface InspectedWorker {
  sessionId: string;
  workerInfo: WorkerInfo;
  snapshot: string | null;
  starting: Promise<unknown>;
}
