import Foundation

/// Output of `noemata compose status --project <dir> --json`.
struct StatusReport: Decodable {
  let projects: [ProjectStatus]
}

struct ProjectStatus: Decodable {
  let name: String
  let dir: String
  let server_url: String?
  let run_dir: String
  let log_dir: String
  let services: [ServiceState]

  /// Whether any service has a live worker or supervisor. A supervisor that outlives its worker,
  /// for example during restart backoff, reports `stale` with a non-null `supervisor`.
  var isActive: Bool {
    services.contains { $0.state == "running" || $0.state == "starting" || $0.supervisor != nil }
  }
}

struct ServiceState: Decodable {
  let service: String
  let state: String
  let worker: RecordedProcess?
  let supervisor: RecordedProcess?
}

struct RecordedProcess: Decodable {
  let pid: Int
  let started_at: String
}
