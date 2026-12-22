import Foundation

public struct ConnectedDevice: Codable, Identifiable, Hashable, Sendable {
  public let id: String
  public let name: String
  public let wireless: Bool

  public init(id: String, name: String, wireless: Bool) {
    self.id = id
    self.name = name
    self.wireless = wireless
  }

  var arguments: [String] { (wireless ? ["-n"] : []) + ["-u", id] }
}

public struct DeviceTools: Sendable {
  public typealias Run = @Sendable (String, [String]) async throws -> Data
  private let run: Run

  public init(run: @escaping Run = DeviceTools.launch) { self.run = run }

  public func discover(wireless: Bool) async throws -> [ConnectedDevice] {
    var devices: [ConnectedDevice] = []
    for network in wireless ? [false, true] : [false] {
      let data = try await run("idevice_id", [network ? "-n" : "-l"])
      for id in String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline).map(String.init) {
        guard DeviceIdentity.valid(id), !devices.contains(where: { $0.id.lowercased() == id.lowercased() }) else {
          continue
        }
        let args = (network ? ["-n"] : []) + ["-u", id, "-s", "-k", "DeviceName"]
        let name =
          (try? await run("ideviceinfo", args)).map {
            String(decoding: $0, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
          } ?? ""
        try Task.checkCancellation()
        devices.append(ConnectedDevice(id: id, name: name.isEmpty ? "Apple device" : name, wireless: network))
      }
    }
    return devices
  }

  public func preflight(_ device: ConnectedDevice) async throws {
    guard DeviceIdentity.valid(device.id) else { throw DeviceFailure("Invalid device identifier.") }
    _ = try await run("idevicepair", device.arguments + ["validate"])
    let plist = try await run(
      "ideviceinfo", device.arguments + ["-x", "-q", "com.apple.mobile.backup", "-k", "WillEncrypt"])
    guard let flag = try? PropertyListSerialization.propertyList(from: plist, format: nil), DeviceArchive.isTrue(flag)
    else {
      throw DeviceFailure(
        "Couldn’t confirm backup encryption. Unlock the device and enable Encrypt local backup in Finder.")
    }
  }

  func capture(_ device: ConnectedDevice, into target: URL) async throws {
    _ = try await run("idevicebackup2", device.arguments + ["backup", target.path])
  }

  public static func launch(_ name: String, arguments: [String]) async throws -> Data {
    let tools = ["idevice_id", "ideviceinfo", "idevicebackup2", "idevicepair"]
    let path = Bundle.main.bundleURL.appending(path: "Contents/Helpers").appending(path: name)
    guard tools.contains(name), FileManager.default.isExecutableFile(atPath: path.path)
    else {
      throw DeviceFailure(
        "Device tools are missing. Reinstall the app for device capture. Finder imports are available without it.")
    }
    return try await execute(path, arguments: arguments, backup: name == "idevicebackup2")
  }

  static func execute(_ path: URL, arguments: [String], backup: Bool) async throws -> Data {
    let name = path.lastPathComponent
    let process = Process()
    process.executableURL = path
    process.arguments = arguments
    process.standardInput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    let output = Pipe()
    if backup { process.standardOutput = FileHandle.nullDevice } else { process.standardOutput = output }
    try Task.checkCancellation()
    try process.run()
    let reader = Task.detached {
      if backup { return Data() }
      defer { try? output.fileHandleForReading.close() }
      return try output.fileHandleForReading.readToEnd() ?? Data()
    }
    let deadline = ContinuousClock.now.advanced(by: .seconds(backup ? 12 * 3600 : 15))
    do {
      while process.isRunning {
        if ContinuousClock.now > deadline {
          throw DeviceFailure("\(name) timed out. Check the connection and unlock the device.")
        }
        try await Task.sleep(for: .milliseconds(120))
      }
      try Task.checkCancellation()
    } catch {
      if process.isRunning { process.terminate() }
      for _ in 0..<30 where process.isRunning { usleep(100_000) }
      if process.isRunning { kill(process.processIdentifier, SIGKILL) }
      process.waitUntilExit()
      _ = await reader.result
      throw error
    }
    let data = try await reader.value
    guard process.terminationStatus == 0 else {
      throw DeviceFailure("\(name) failed. Check the connection, unlock the device and trust this Mac in Finder.")
    }
    return data
  }
}
