/** Settings of the ClickHouse integration. */
export interface ClickHouseSettings {
  /**
   * The oldest ClickHouse release, in `major.minor` format, whose features
   * the deployment's frames, views, and resources may use. Each revision
   * records this value when it is set.
   */
  compatibility?: string;
  /** Defaults to the project's managed database. External targets require an explicit endpoint. */
  prometheus?: false | ClickHousePrometheusTarget;
}

export interface ClickHousePrometheusTarget {
  /** Metrics URL. Its query string is sent as scrape parameters. */
  endpoint: string;
  /**
   * Reads `CLICKHOUSE_PROMETHEUS_USERNAME` and `CLICKHOUSE_PROMETHEUS_PASSWORD`
   * from the collector environment as basic-auth credentials. ClickHouse
   * Cloud uses an API key ID and secret for these credentials.
   */
  basic_auth?: boolean;
}
