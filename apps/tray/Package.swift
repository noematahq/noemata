// swift-tools-version:5.9
import PackageDescription

let package = Package(
  name: "NoemataTray",
  platforms: [.macOS(.v13)],
  targets: [
    .executableTarget(name: "NoemataTray", path: "Sources/NoemataTray")
  ]
)
