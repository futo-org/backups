import Foundation
import Testing

@testable import BackupsCore

struct DeviceToolsTests {
  @Test func drainsHelperOutputLargerThanAPipe() async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let file = f.root.appending(path: "output")
    let data = Data(repeating: 65, count: 2 * 1024 * 1024)
    try data.write(to: file)
    let output = try await DeviceTools.execute(URL(fileURLWithPath: "/bin/cat"), arguments: [file.path], backup: false)
    #expect(output == data)
  }

  @Test func discoveryPrefersUSBAndRejectsInvalidIdentifiers() async throws {
    let tools = DeviceTools { name, _ in
      Data((name == "idevice_id" ? DeviceFixture.device.id + "\n--invalid\n" : "Test iPhone\n").utf8)
    }
    #expect(try await tools.discover(wireless: true) == [DeviceFixture.device])
  }

  @Test(arguments: [true, false]) func preflight(_ enabled: Bool) async throws {
    let tools = DeviceTools { name, args in
      #expect(args.prefix(3) == ["-n", "-u", DeviceFixture.device.id])
      if name == "idevicepair" { #expect(args.last == "validate") }
      if name == "ideviceinfo" { #expect(args.last == "WillEncrypt") }
      return try PropertyListSerialization.data(fromPropertyList: enabled, format: .xml, options: 0)
    }
    let device = ConnectedDevice(id: DeviceFixture.device.id, name: "Test", wireless: true)
    if enabled {
      try await tools.preflight(device)
    } else {
      await #expect(throws: DeviceFailure.self) { try await tools.preflight(device) }
    }
  }
}
