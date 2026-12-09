import Foundation

/// Time allowed for one status read, including the shell's startup files.
private let statusTimeout: TimeInterval = 30

/// How a project runs `noemata`.
enum ProjectCLI: Equatable {
  /// An executable `node_modules/.bin/noemata`.
  case bin(String)
  /// A Yarn Plug'n'Play project rooted at the directory. Plug'n'Play doesn't create
  /// `node_modules/.bin`, so the command runs as `yarn noemata` in that directory.
  case yarn(root: String)
  /// The `noemata` on the shell's `PATH`.
  case path
}

/// Finds the nearest `node_modules/.bin/noemata` or Yarn Plug'n'Play root (`.pnp.cjs`) at or
/// above `dir`, falling back to `noemata` on the shell's `PATH`.
func projectCLI(_ dir: String) -> ProjectCLI {
  var current = dir
  while true {
    let bin = (current as NSString).appendingPathComponent("node_modules/.bin/noemata")
    if FileManager.default.isExecutableFile(atPath: bin) {
      return .bin(bin)
    }
    if FileManager.default.fileExists(atPath: (current as NSString).appendingPathComponent(".pnp.cjs")) {
      return .yarn(root: current)
    }
    let parent = (current as NSString).deletingLastPathComponent
    if parent == current {
      return .path
    }
    current = parent
  }
}

/// The shell command that runs `cli` with `arguments`. For `.path`, the command exits with
/// code 127 when the shell finds no `noemata`.
func shellCommand(_ cli: ProjectCLI, _ arguments: [String]) -> String {
  let quoted = arguments.map(shellQuote).joined(separator: " ")
  switch cli {
  case .bin(let path):
    return "\(shellQuote(path)) \(quoted)"
  case .yarn(let root):
    return "cd \(shellQuote(root)) && yarn noemata \(quoted)"
  case .path:
    return "{ command -v noemata >/dev/null 2>&1 || exit 127; }; noemata \(quoted)"
  }
}

/// Reads one project's status with `noemata compose status --project <dir> --json`.
func readProjectStatus(_ dir: String) async throws -> ProjectStatus {
  let arguments = ["compose", "status", "--project", dir, "--json"]
  let output = try await runNoemata(dir, arguments, timeout: statusTimeout)
  guard let status = try JSONDecoder().decode(StatusReport.self, from: output).projects.first
  else {
    throw CommandError.failed(
      command: "noemata compose status", exitCode: 0, output: "The output lists no project.")
  }
  return status
}

/// Runs the project's `noemata` command with `arguments` and returns its output.
///
/// The command runs in an interactive login shell (`$SHELL -ilc`), which loads the same startup
/// files as a terminal, including version managers such as nvm that set up `node`. Startup
/// files can print to stdout, so the script prints a marker line before and after the command's
/// output and excludes startup output when both markers are present. If either marker is missing,
/// the function returns all stdout.
func runNoemata(_ dir: String, _ arguments: [String], timeout: TimeInterval?) async throws
  -> Data
{
  let marker = "__NOEMATA_\(UUID().uuidString)__"
  let cli = projectCLI(dir)
  let script =
    "printf '\\n%s\\n' \(marker); \(shellCommand(cli, arguments)); code=$?; printf '\\n%s\\n' \(marker); exit $code"
  let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
  let result = try await runCommand(shell, ["-ilc", script], timeout: timeout)
  let output = between(marker, in: result.stdout)
  if cli == .path && result.exitCode == 127 {
    throw CommandError.noCLI
  }
  if result.exitCode != 0 {
    let text = String(decoding: output, as: UTF8.self) + result.stderr
    throw CommandError.failed(
      command: "noemata \(arguments.joined(separator: " "))", exitCode: result.exitCode,
      output: lastLines(of: text, count: 20))
  }
  return output
}

/// Returns the bytes between the first two lines equal to `marker`, or all of `data` if either
/// line is missing.
private func between(_ marker: String, in data: Data) -> Data {
  let line = Data("\n\(marker)\n".utf8)
  guard let start = data.range(of: line),
    let end = data.range(of: line, in: start.upperBound..<data.endIndex)
  else {
    return data
  }
  return data.subdata(in: start.upperBound..<end.lowerBound)
}

private func shellQuote(_ value: String) -> String {
  "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

func lastLines(of text: String, count: Int) -> String {
  text.split(separator: "\n", omittingEmptySubsequences: true).suffix(count).joined(separator: "\n")
}
