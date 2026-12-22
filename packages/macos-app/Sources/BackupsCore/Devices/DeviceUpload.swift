import Foundation

public struct DeviceUpload: Sendable, Identifiable {
  struct Metadata: Codable, Sendable {
    let device: ConnectedDevice
    let repository: String
  }

  let directory: URL
  let metadata: Metadata
  public var id: URL { directory }
  public var device: ConnectedDevice { metadata.device }
  public var repository: String { metadata.repository }
  var marker: URL { directory.appending(path: "ready.json") }

  func receipt() throws -> DeviceStreamResult {
    let data = try DeviceArchive.metadata(marker)
    let receipt = try JSONDecoder().decode(DeviceStreamResult.self, from: data)
    guard receipt.snapshot.wholeMatch(of: /[0-9a-f]{64}/) != nil, receipt.bytes > 0 else {
      throw DeviceFailure("The cached device backup is incomplete.")
    }
    return receipt
  }
}
