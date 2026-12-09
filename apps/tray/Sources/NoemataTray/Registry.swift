import Foundation

/// Path to the per-user registry of project config and manifest files.
let registryFile = (NSHomeDirectory() as NSString).appendingPathComponent(".noemata/registry.json")

private let projectConfig = "noemata.json"
private let projectsConfig = "noemata.projects.json"

struct RegisteredProjects {
  /// Absolute project directories, deduplicated and sorted.
  let dirs: [String]
  let stale: [StaleEntry]
}

struct StaleEntry {
  /// Absolute path of the registered file, or of a project file that a registered manifest lists.
  let file: String
  let problem: String
}

enum RegistryError: LocalizedError {
  case invalid(file: String, problem: String)

  var errorDescription: String? {
    switch self {
    case .invalid(let file, let problem):
      return "\(abbreviatePath(file)) is invalid: \(problem)."
    }
  }
}

/// Expands registered `noemata.projects.json` manifests into project directories. Returns no
/// projects when the registry is missing and reports unresolved entries as stale.
func readRegistry() throws -> RegisteredProjects {
  guard let data = FileManager.default.contents(atPath: registryFile) else {
    return RegisteredProjects(dirs: [], stale: [])
  }
  guard
    let document = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let entries = document["projects"] as? [String]
  else {
    throw RegistryError.invalid(
      file: registryFile, problem: "expected an object with a \"projects\" array of file paths")
  }

  let registryDir = (registryFile as NSString).deletingLastPathComponent
  var dirs = Set<String>()
  var stale: [StaleEntry] = []
  for entry in entries {
    let file = resolvePath(entry, relativeTo: registryDir)
    switch (file as NSString).lastPathComponent {
    case projectConfig:
      if let dir = projectDir(of: file, listedIn: nil, stale: &stale) {
        dirs.insert(dir)
      }
    case projectsConfig:
      for listed in manifestEntries(file, stale: &stale) {
        if let dir = projectDir(of: listed, listedIn: file, stale: &stale) {
          dirs.insert(dir)
        }
      }
    default:
      stale.append(
        StaleEntry(file: file, problem: "not a \(projectConfig) or \(projectsConfig) file"))
    }
  }
  return RegisteredProjects(
    dirs: dirs.sorted(), stale: stale.sorted { $0.file < $1.file })
}

/// The `noemata.json` files that the manifest at `file` lists.
private func manifestEntries(_ file: String, stale: inout [StaleEntry]) -> [String] {
  guard let data = FileManager.default.contents(atPath: file) else {
    stale.append(StaleEntry(file: file, problem: "file not found"))
    return []
  }
  guard
    let document = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let projects = document["projects"] as? [[String: Any]]
  else {
    stale.append(StaleEntry(file: file, problem: "expected a \"projects\" array"))
    return []
  }
  let manifestDir = (file as NSString).deletingLastPathComponent
  return projects.compactMap { $0["dir"] as? String }.map {
    (resolvePath($0, relativeTo: manifestDir) as NSString).appendingPathComponent(projectConfig)
  }
}

/// Returns the directory containing `file`, or `nil` and records a stale entry when `file` is
/// missing.
private func projectDir(of file: String, listedIn manifest: String?, stale: inout [StaleEntry])
  -> String?
{
  guard FileManager.default.fileExists(atPath: file) else {
    let problem = manifest.map { "listed in \($0), but the file is missing" } ?? "file not found"
    stale.append(StaleEntry(file: file, problem: problem))
    return nil
  }
  return (file as NSString).deletingLastPathComponent
}

/// Resolves an absolute path, a path that starts with `~/`, or a path relative to `base`.
private func resolvePath(_ path: String, relativeTo base: String) -> String {
  let expanded = (path as NSString).expandingTildeInPath
  let absolute =
    expanded.hasPrefix("/") ? expanded : (base as NSString).appendingPathComponent(expanded)
  return (absolute as NSString).standardizingPath
}

/// Replaces the home directory prefix with `~`.
func abbreviatePath(_ path: String) -> String {
  (path as NSString).abbreviatingWithTildeInPath
}
