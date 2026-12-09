import AppKit

MainActor.assumeIsolated {
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let controller = MenuController()
  withExtendedLifetime(controller) {
    app.run()
  }
}
