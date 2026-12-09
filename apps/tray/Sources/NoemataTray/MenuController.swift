import AppKit

/// What the menu knows about one registered project.
struct ProjectEntry {
  let dir: String
  /// The last status read, kept while a newer read runs or after a read fails.
  var status: ProjectStatus?
  /// The error of the last read, or `nil` when it succeeded.
  var error: String?

  var name: String { status?.name ?? (dir as NSString).lastPathComponent }
  var isActive: Bool { status?.isActive ?? false }
}

/// Reads the registry and project statuses when the menu opens, after each action, when a
/// project's PID directory changes, and every five minutes.
@MainActor
final class MenuController: NSObject, NSMenuDelegate {
  private static let pollInterval: TimeInterval = 300

  private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let menu = NSMenu()
  /// Registered projects in the sorted order returned by `readRegistry()`.
  private var entries: [ProjectEntry] = []
  private var stale: [StaleEntry] = []
  private var registryError: String?
  /// The project directory whose start or stop is in progress, with a label for the menu.
  private var pending: (dir: String, label: String)?
  private var refreshing = false
  /// Set when a refresh is requested while one runs; the running refresh then reads once more.
  private var refreshQueued = false
  /// One watcher per existing PID directory, keyed by path.
  private var watchers: [String: DispatchSourceFileSystemObject] = [:]

  override init() {
    super.init()
    menu.delegate = self
    menu.autoenablesItems = false
    statusItem.menu = menu
    updateIcon()
    rebuildMenu()
    Timer.scheduledTimer(withTimeInterval: Self.pollInterval, repeats: true) { [weak self] _ in
      Task { @MainActor in await self?.refresh() }
    }
    Task { await refresh() }
  }

  func menuWillOpen(_ menu: NSMenu) {
    Task { await refresh() }
  }

  private func refresh() async {
    guard !refreshing else {
      refreshQueued = true
      return
    }
    refreshing = true
    repeat {
      refreshQueued = false
      await readAll()
    } while refreshQueued
    refreshing = false
    watchRunDirectories()
  }

  /// Reads the registry, then reads each project's status in parallel. The menu updates as each
  /// read finishes and retains the last known status while a read is pending or fails.
  private func readAll() async {
    let registered: RegisteredProjects
    do {
      registered = try readRegistry()
      registryError = nil
    } catch {
      registryError = error.localizedDescription
      rebuildMenu()
      return
    }
    let previous = Dictionary(uniqueKeysWithValues: entries.map { ($0.dir, $0) })
    entries = registered.dirs.map { previous[$0] ?? ProjectEntry(dir: $0) }
    stale = registered.stale
    rebuildMenu()

    await withTaskGroup(of: (String, Result<ProjectStatus, Error>).self) { group in
      for dir in registered.dirs {
        group.addTask {
          do {
            return (dir, .success(try await readProjectStatus(dir)))
          } catch {
            return (dir, .failure(error))
          }
        }
      }
      for await (dir, result) in group {
        guard let index = entries.firstIndex(where: { $0.dir == dir }) else {
          continue
        }
        switch result {
        case .success(let status):
          entries[index].status = status
          entries[index].error = nil
        case .failure(let error):
          entries[index].error = error.localizedDescription
        }
        updateIcon()
        rebuildMenu()
      }
    }
  }

  /// Refreshes when a service writes or removes its PID file.
  private func watchRunDirectories() {
    let dirs = Set(entries.compactMap { $0.status?.run_dir })
    for (dir, source) in watchers where !dirs.contains(dir) {
      source.cancel()
      watchers[dir] = nil
    }
    for dir in dirs where watchers[dir] == nil {
      let descriptor = open(dir, O_EVTONLY)
      // A project that never started has no PID directory; the poll picks it up later.
      guard descriptor >= 0 else {
        continue
      }
      let source = DispatchSource.makeFileSystemObjectSource(
        fileDescriptor: descriptor, eventMask: [.write, .delete, .rename], queue: .main)
      source.setEventHandler { [weak self] in
        Task { @MainActor in await self?.refresh() }
      }
      source.setCancelHandler { close(descriptor) }
      source.resume()
      watchers[dir] = source
    }
  }

  private func updateIcon() {
    statusItem.button?.image = menuBarImage(active: entries.contains { $0.isActive })
  }

  private func rebuildMenu() {
    menu.removeAllItems()

    if let registryError {
      menu.addItem(disabledItem("Cannot read the project registry"))
      menu.addItem(disabledItem(firstLine(of: registryError)))
      menu.addItem(.separator())
    }

    if entries.isEmpty && registryError == nil {
      menu.addItem(disabledItem("No projects registered"))
      menu.addItem(disabledItem("Run noemata init in a project directory"))
    }
    for entry in entries {
      menu.addItem(projectItem(entry))
    }

    if !stale.isEmpty {
      menu.addItem(.separator())
      for entry in stale {
        let item = disabledItem("\(abbreviatePath(entry.file)) — \(entry.problem)")
        item.image = NSImage(
          systemSymbolName: "exclamationmark.triangle", accessibilityDescription: "Stale entry")
        menu.addItem(item)
      }
    }

    menu.addItem(.separator())
    menu.addItem(actionItem("Refresh", #selector(refreshClicked), value: nil))
    menu.addItem(actionItem("Quit Noemata", #selector(quitClicked), value: nil))
  }

  private func projectItem(_ entry: ProjectEntry) -> NSMenuItem {
    let pendingLabel = pending?.dir == entry.dir ? pending?.label : nil
    let title = pendingLabel.map { "\(entry.name) — \($0)…" } ?? entry.name
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    item.state = entry.isActive ? .on : .off
    item.toolTip = entry.dir
    if entry.error != nil {
      item.image = NSImage(
        systemSymbolName: "exclamationmark.triangle", accessibilityDescription: "Status unavailable")
    }

    let submenu = NSMenu()
    submenu.autoenablesItems = false
    submenu.addItem(disabledItem(abbreviatePath(entry.dir)))
    submenu.addItem(.separator())
    if let error = entry.error {
      submenu.addItem(disabledItem("Cannot read the status"))
      for line in lastLines(of: error, count: 5).split(separator: "\n") {
        submenu.addItem(disabledItem(String(line)))
      }
      submenu.addItem(.separator())
    }
    if let status = entry.status {
      for service in status.services {
        submenu.addItem(disabledItem(describe(service)))
      }
      submenu.addItem(.separator())
    } else if entry.error == nil {
      submenu.addItem(disabledItem("Reading the status…"))
      submenu.addItem(.separator())
    }

    let toggle =
      entry.isActive
      ? actionItem("Stop", #selector(stopClicked(_:)), value: entry.dir)
      : actionItem("Start", #selector(startClicked(_:)), value: entry.dir)
    toggle.isEnabled = pending == nil
    submenu.addItem(toggle)
    if let url = entry.status?.server_url {
      submenu.addItem(actionItem("Open Noemata", #selector(openURLClicked(_:)), value: url))
    }
    if let logDir = entry.status?.log_dir {
      submenu.addItem(
        actionItem("Show Logs in Finder", #selector(revealClicked(_:)), value: logDir))
    }
    submenu.addItem(
      actionItem("Show Project in Finder", #selector(revealClicked(_:)), value: entry.dir))

    item.submenu = submenu
    return item
  }

  @objc private func refreshClicked() {
    Task { await refresh() }
  }

  @objc private func quitClicked() {
    NSApp.terminate(nil)
  }

  @objc private func openURLClicked(_ sender: NSMenuItem) {
    if let value = sender.representedObject as? String, let url = URL(string: value) {
      NSWorkspace.shared.open(url)
    }
  }

  @objc private func revealClicked(_ sender: NSMenuItem) {
    if let path = sender.representedObject as? String {
      NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }
  }

  @objc private func startClicked(_ sender: NSMenuItem) {
    guard let entry = entry(for: sender) else {
      return
    }
    // Only one project runs at a time: stop every other active project first.
    let others = entries.filter { $0.dir != entry.dir && $0.isActive }.map(\.dir)
    perform(on: entry, label: "starting") {
      for other in others {
        _ = try await runNoemata(
          other, ["compose", "stop", "--project", other], timeout: nil)
      }
      _ = try await runNoemata(
        entry.dir, ["compose", "up", "--detach", "--no-open", "--project", entry.dir],
        timeout: nil)
    }
  }

  @objc private func stopClicked(_ sender: NSMenuItem) {
    guard let entry = entry(for: sender) else {
      return
    }
    perform(on: entry, label: "stopping") {
      _ = try await runNoemata(
        entry.dir, ["compose", "stop", "--project", entry.dir], timeout: nil)
    }
  }

  private func entry(for sender: NSMenuItem) -> ProjectEntry? {
    let dir = sender.representedObject as? String
    return entries.first { $0.dir == dir }
  }

  private func perform(
    on entry: ProjectEntry, label: String, _ action: @escaping @MainActor () async throws -> Void
  ) {
    pending = (entry.dir, label)
    rebuildMenu()
    Task {
      do {
        try await action()
      } catch {
        showError(title: "Could not finish \(label) \(entry.name)", error: error)
      }
      pending = nil
      await refresh()
    }
  }

  private func showError(title: String, error: Error) {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = error.localizedDescription
    alert.alertStyle = .warning
    NSApp.activate(ignoringOtherApps: true)
    alert.runModal()
  }

  private func actionItem(_ title: String, _ action: Selector, value: Any?) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
    item.target = self
    item.representedObject = value
    return item
  }

  private func disabledItem(_ title: String) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    item.isEnabled = false
    return item
  }
}

private let serviceNames = ["clickhouse": "ClickHouse", "collector": "Collector", "noemata": "Server"]

private func describe(_ service: ServiceState) -> String {
  let name = serviceNames[service.service] ?? service.service
  switch service.state {
  case "running":
    return "\(name): running (pid \(service.worker?.pid ?? 0))"
  case "starting":
    return "\(name): starting"
  case "stale":
    return "\(name): exited (stale PID file)"
  case "stopped":
    return "\(name): stopped"
  case "unmanaged":
    return "\(name): not managed"
  default:
    return "\(name): \(service.state)"
  }
}

private func firstLine(of text: String) -> String {
  String(text.split(separator: "\n", omittingEmptySubsequences: true).first ?? "")
}

private let logo = Bundle.main.image(forResource: "MenuBarIcon")

/// Returns the Noemata logo as a template image, with a dot while any project runs.
/// Uses a system symbol when the app bundle does not contain the logo.
private func menuBarImage(active: Bool) -> NSImage? {
  guard let logo else {
    let symbol = active ? "circle.circle.fill" : "circle.circle"
    let image = NSImage(systemSymbolName: symbol, accessibilityDescription: "Noemata")
    image?.isTemplate = true
    return image
  }
  let image = NSImage(size: logo.size, flipped: false) { rect in
    logo.draw(in: rect)
    if active {
      let dot = CGRect(x: rect.maxX - 7, y: rect.minY, width: 7, height: 7)
      // Clear a ring around the dot so it stays distinct from the logo's outer arc.
      NSGraphicsContext.current?.compositingOperation = .clear
      NSBezierPath(ovalIn: dot.insetBy(dx: -1.5, dy: -1.5)).fill()
      NSGraphicsContext.current?.compositingOperation = .sourceOver
      NSColor.black.setFill()
      NSBezierPath(ovalIn: dot).fill()
    }
    return true
  }
  image.isTemplate = true
  image.accessibilityDescription = active ? "Noemata, a project is running" : "Noemata"
  return image
}
