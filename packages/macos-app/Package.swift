// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "FutoBackupsMac",
  platforms: [.macOS(.v26)],
  products: [
    .executable(name: "FutoBackups", targets: ["FutoBackups"]),
    .executable(name: "FutoDevices", targets: ["FutoDevices"]),
    .library(name: "BackupsCore", targets: ["BackupsCore"]),
  ],
  dependencies: [
    .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.10.1")
  ],
  targets: [
    .target(name: "BackupsCore"),
    .target(name: "DeviceUI", dependencies: ["BackupsCore"]),
    .executableTarget(name: "FutoDevices", dependencies: ["DeviceUI"]),
    .executableTarget(
      name: "FutoBackups",
      dependencies: ["BackupsCore", "DeviceUI", .product(name: "Sparkle", package: "Sparkle")],
      linkerSettings: [
        .unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])
      ]),
    .testTarget(name: "BackupsCoreTests", dependencies: ["BackupsCore"]),
    .testTarget(name: "DeviceUITests", dependencies: ["DeviceUI", "BackupsCore"]),
  ]
)
