import Foundation
import Synchronization
import Testing

@testable import BackupsCore

struct DeviceStreamTests {
  private struct Runner: ResticExecuting {
    let result: ResticResult

    func run(_ invocation: ResticInvocation, onLine: @escaping @Sendable (String) -> Void) async throws -> ResticResult
    {
      #expect(invocation.arguments == [DeviceFixture.device.id, "usb", "full"])
      #expect(invocation.environment["FUTO_UPLOAD_CONNECTIONS"] == "2")
      #expect(invocation.environment["FUTO_PACK_SIZE_MIB"] == "16")
      #expect(invocation.environment["FUTO_DEVICE_CACHE"] == nil)
      #expect(invocation.environment["RESTIC_PASSWORD"] == "synthetic")
      #expect(invocation.environment["RESTIC_REPOSITORY"] == "loopback")
      let tmp = try #require(invocation.environment["TMPDIR"])
      let attrs = try FileManager.default.attributesOfItem(atPath: tmp)
      #expect((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o700)
      try Data([1, 2, 3]).write(to: URL(filePath: tmp).appending(path: "manifest"))
      onLine(#"{"received":1024,"added":512}"#)
      return result
    }
  }

  @Test(arguments: ["success", "device", "encryption", "invalid", "incomplete", "storage", "cancelled", "bad-receipt"])
  func removesTemporaryFilesAfterEachAttempt(_ outcome: String) async throws {
    let f = try DeviceFixture()
    defer { f.clean() }
    let id = String(repeating: "a", count: 64)
    let bytes = Data("{\"snapshot\":\"\(id)\",\"added\":512,\"bytes\":1024}\n".utf8)
    let result = ResticResult(
      exitCode: outcome == "success" || outcome == "bad-receipt" ? 0 : 1,
      stdout: outcome == "bad-receipt" ? Data() : bytes, stderr: "service warning\n\(outcome)")
    let stream = DeviceStream(runner: Runner(result: result), home: f.root.path, temporaryDirectory: f.root)
    let events = Mutex<[DeviceStreamProgress]>([])
    let original = try FileManager.default.contentsOfDirectory(atPath: f.root.path)
    do {
      let receipt = try await stream.capture(
        DeviceFixture.device, full: true, repositoryID: "repo", repositoryURL: "loopback", password: "synthetic",
        connections: 2, packSizeMiB: 16
      ) { progress in
        events.withLock { $0.append(progress) }
      }
      #expect(outcome == "success")
      #expect(receipt.snapshot == id && receipt.added == 512)
    } catch is CancellationError {
      #expect(outcome == "cancelled")
    } catch let error as DeviceFailure {
      #expect(outcome != "success" && outcome != "cancelled")
      if outcome == "device" { #expect(error.streamCode == "device") }
      #expect(!error.localizedDescription.contains("synthetic"))
    }
    let received = events.withLock { $0 }
    #expect(received.count == 1)
    #expect(received.first?.received == 1024)
    #expect(received.first?.added == 512)
    #expect(try FileManager.default.contentsOfDirectory(atPath: f.root.path) == original)
  }

  @Test func decodesIndependentTransferCounters() throws {
    let update = try JSONDecoder().decode(
      DeviceStreamProgress.self, from: Data(#"{"uploaded":512,"cached":1024}"#.utf8))
    #expect(update.uploaded == 512)
    #expect(update.cached == 1024)
    #expect(update.received == 0)
  }

  @Test func preservesOnlySafeFailureDetails() throws {
    for code in ["http-507", "http-503", "http-401"] {
      let failure = DeviceStream.failure(code)
      #expect(failure.streamCode == "HTTP " + code.suffix(3))
      #expect(!ErrorMessage.isCancellation(failure))
    }
    let unknown = DeviceStream.failure("unexpected URL with private details")
    #expect(unknown.streamCode == "storage")
    #expect(!unknown.localizedDescription.contains("private"))
    let event = try JSONDecoder().decode(DeviceStreamProgress.self, from: Data(#"{"retrying":true}"#.utf8))
    #expect(event.retrying == true)
  }
}
