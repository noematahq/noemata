import Foundation

struct CommandResult {
  let exitCode: Int32
  let stdout: Data
  let stderr: String
}

/// How long to wait for the pipes to close after the process exits. A background child of the
/// process can hold them open for as long as it runs.
private let pipeDrainGrace: TimeInterval = 1

/// Runs `executable` with `arguments` and returns once the process exits, with the output read
/// by then. With a `timeout`, terminates the process if it still runs and throws
/// `CommandError.timedOut` once the timeout passes, whether or not the process has exited.
func runCommand(_ executable: String, _ arguments: [String], timeout: TimeInterval?) async throws
  -> CommandResult
{
  try await withCheckedThrowingContinuation { continuation in
    let resume = ResumeOnce(continuation)
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    process.standardInput = FileHandle.nullDevice
    let stdout = Pipe()
    let stderr = Pipe()
    process.standardOutput = stdout
    process.standardError = stderr
    let stdoutData = PipeOutput(stdout)
    let stderrData = PipeOutput(stderr)

    process.terminationHandler = { process in
      let deadline = DispatchTime.now() + pipeDrainGrace
      resume.resume(
        with: .success(
          CommandResult(
            exitCode: process.terminationStatus,
            stdout: stdoutData.data(waitingUntil: deadline),
            stderr: String(decoding: stderrData.data(waitingUntil: deadline), as: UTF8.self)
          )))
    }
    do {
      try process.run()
    } catch {
      resume.resume(with: .failure(error))
      return
    }
    if let timeout {
      DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
        if process.isRunning {
          process.terminate()
        }
        resume.resume(with: .failure(CommandError.timedOut(seconds: Int(timeout))))
      }
    }
  }
}

/// Resumes a continuation on the first call and ignores later calls.
private final class ResumeOnce: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<CommandResult, Error>?

  init(_ continuation: CheckedContinuation<CommandResult, Error>) {
    self.continuation = continuation
  }

  func resume(with result: Result<CommandResult, Error>) {
    lock.lock()
    let pending = continuation
    continuation = nil
    lock.unlock()
    pending?.resume(with: result)
  }
}

/// The bytes read from a pipe as they arrive, so a full pipe buffer cannot block the writer.
private final class PipeOutput: @unchecked Sendable {
  private let lock = NSLock()
  private var buffer = Data()
  private let closed = DispatchSemaphore(value: 0)

  init(_ pipe: Pipe) {
    pipe.fileHandleForReading.readabilityHandler = { [self] handle in
      let chunk = handle.availableData
      if chunk.isEmpty {
        handle.readabilityHandler = nil
        closed.signal()
        return
      }
      lock.lock()
      buffer.append(chunk)
      lock.unlock()
    }
  }

  /// Waits until end-of-file or `deadline`, whichever comes first, and returns the bytes read.
  func data(waitingUntil deadline: DispatchTime) -> Data {
    _ = closed.wait(timeout: deadline)
    lock.lock()
    defer { lock.unlock() }
    return buffer
  }
}

enum CommandError: LocalizedError {
  case failed(command: String, exitCode: Int32, output: String)
  case timedOut(seconds: Int)
  case noCLI

  var errorDescription: String? {
    switch self {
    case .failed(let command, let exitCode, let output):
      return "\(command) exited with code \(exitCode).\n\n\(output)"
    case .timedOut(let seconds):
      return "No answer after \(seconds) s."
    case .noCLI:
      return
        "No noemata CLI found.\nInstall it in the project: npm install -D noemata\nOr globally: npm install -g noemata"
    }
  }
}
