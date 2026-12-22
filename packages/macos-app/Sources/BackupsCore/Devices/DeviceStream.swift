import Foundation

public struct DeviceStreamProgress: Decodable, Sendable {
  public let received: Int64
  public let added: Int64
  public let retrying: Bool?
  public let uploaded: Int64?
  public let cached: Int64?
  public let spilled: Bool?
  public let uploadDelayed: Bool?

  private enum CodingKeys: CodingKey { case received, added, retrying, uploaded, cached, spilled, uploadDelayed }
  public init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    retrying = try values.decodeIfPresent(Bool.self, forKey: .retrying)
    uploaded = try values.decodeIfPresent(Int64.self, forKey: .uploaded)
    cached = try values.decodeIfPresent(Int64.self, forKey: .cached)
    spilled = try values.decodeIfPresent(Bool.self, forKey: .spilled)
    uploadDelayed = try values.decodeIfPresent(Bool.self, forKey: .uploadDelayed)
    if retrying == nil && uploaded == nil && cached == nil && spilled == nil && uploadDelayed == nil {
      received = try values.decode(Int64.self, forKey: .received)
      added = try values.decode(Int64.self, forKey: .added)
    } else {
      received = 0
      added = 0
    }
  }
}

struct DeviceStreamResult: Decodable {
  let snapshot: String
  let added: Int64
  let bytes: Int64
}

struct DeviceStream: Sendable {
  let runner: any ResticExecuting
  let home: String
  let temporaryDirectory: URL

  func capture(
    _ device: ConnectedDevice, full: Bool, repositoryID: String, repositoryURL: String, password: String,
    connections: Int = ProcessInfo.processInfo.activeProcessorCount, packSizeMiB: Int = 4,
    cache: DeviceUpload? = nil, resume: Bool = false,
    progress: @escaping @Sendable (DeviceStreamProgress) -> Void
  ) async throws -> CloudReceipt {
    guard DeviceIdentity.valid(device.id) else { throw DeviceFailure("Invalid device identifier.") }
    let folder = temporaryDirectory.appending(path: "FUTO-Device-" + UUID().uuidString)
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: folder) }
    var environment = [
      "RESTIC_REPOSITORY": repositoryURL, "RESTIC_PASSWORD": password, "HOME": home,
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR": folder.path,
      "FUTO_UPLOAD_CONNECTIONS": String(max(1, connections)), "FUTO_PACK_SIZE_MIB": String(packSizeMiB),
    ]
    if let cache {
      guard cache.repository == repositoryID, cache.device.id == device.id else {
        throw DeviceFailure("The upload belongs to another device or repository.")
      }
      environment["FUTO_DEVICE_CACHE"] = cache.directory.path
      environment["FUTO_CACHE_RESERVE_BYTES"] = String(5 << 30)
      environment["FUTO_CACHE_LIMIT_BYTES"] = "0"
    }
    if resume {
      guard let cache else { throw DeviceFailure("No saved upload is available.") }
      _ = try cache.receipt()
      environment["FUTO_DEVICE_RESUME"] = "1"
    }
    let invocation = ResticInvocation(
      arguments: [device.id, device.wireless ? "wifi" : "usb", full ? "full" : "incremental"],
      environment: environment)
    let result = try await runner.run(invocation) { line in
      if let value = try? JSONDecoder().decode(DeviceStreamProgress.self, from: Data(line.utf8)) { progress(value) }
    }
    if result.exitCode != 0 {
      let code = result.stderr.split(whereSeparator: \.isNewline).last?.trimmingCharacters(in: .whitespaces) ?? ""
      if code == "cancelled" { throw CancellationError() }
      throw Self.failure(code)
    }
    guard let line = result.stdout.split(separator: 10).last,
      let receipt = try? JSONDecoder().decode(DeviceStreamResult.self, from: Data(line)),
      receipt.snapshot.wholeMatch(of: /[0-9a-f]{64}/) != nil, receipt.added >= 0, receipt.bytes > 0
    else {
      throw DeviceFailure("Couldn’t confirm that the stream finished. Refresh the cloud snapshot list before retrying.")
    }
    return CloudReceipt(repository: repositoryID, snapshot: receipt.snapshot, added: receipt.added)
  }

  static func failure(_ code: String) -> DeviceFailure {
    let message: String
    switch code {
    case "encryption":
      message = "The device couldn’t confirm Apple backup encryption. Check Encrypt local backup in Finder."
    case "device": message = "Device connection failed. Check trust and approval on your device, then retry."
    case "incomplete": message = "The device did not finish the backup. Existing snapshots are unchanged."
    case "invalid": message = "The backup could not be verified. Try a fresh full stream."
    case "network": message = "The connection to FUTO Cloud failed. Check the network and retry."
    case "local-space": message = "This Mac ran out of temporary storage. Free some space and try again."
    case "lock": message = "FUTO Devices lost its repository lock. Refresh cloud snapshots before retrying."
    case "http-401", "http-403": message = "FUTO Cloud denied access. Check your account and reopen the repository."
    case "http-507": message = "FUTO Cloud is out of storage. Check available space before retrying."
    default:
      if code.wholeMatch(of: /http-[45][0-9]{2}/) != nil {
        message = "The cloud service returned an error. Refresh cloud snapshots before retrying."
      } else {
        return DeviceFailure(
          "Streaming to FUTO Cloud failed. Check the connection, available storage and the cloud snapshot list before retrying.",
          streamCode: "storage")
      }
    }
    let label = code.hasPrefix("http-") ? "HTTP " + code.suffix(3) : code
    return DeviceFailure("\(message) (\(label))", streamCode: String(label))
  }
}
