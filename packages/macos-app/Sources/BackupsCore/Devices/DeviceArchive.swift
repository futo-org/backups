import CryptoKit
import Foundation

public struct DeviceFailure: LocalizedError, Sendable {
  public let errorDescription: String?
  public let streamCode: String?
  public init(_ message: String) {
    errorDescription = message
    streamCode = nil
  }
  init(_ message: String, streamCode: String) {
    errorDescription = message
    self.streamCode = streamCode
  }
}

public struct DeviceInventory: Equatable, Codable, Sendable {
  public let format: String
  public let files: Int
  public let bytes: Int64
  public let sha256: String
}

public struct DeviceIdentity: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  public let name: String
  public let model: String?
  public let version: String?
  public let backupDate: Date?

  public static func valid(_ id: String) -> Bool {
    id.wholeMatch(of: /[0-9a-fA-F]{8}-[0-9a-fA-F]{16}|[0-9a-fA-F]{40}/) != nil
  }
}

enum DeviceArchive {
  static let record = "futo-iphone.json"
  static let base = "MobileSync/Backup"
  static var manager: FileManager { FileManager.default }

  static func requireType(_ url: URL, _ type: FileAttributeType) throws -> Int64 {
    let attributes = try manager.attributesOfItem(atPath: url.path)
    guard attributes[.type] as? FileAttributeType == type,
      let size = attributes[.size] as? NSNumber
    else { throw DeviceFailure("The backup contains a link, special file or unexpected directory.") }
    return size.int64Value
  }

  static func metadata(_ url: URL, limit: Int64 = 128 * 1024 * 1024) throws -> Data {
    guard try requireType(url, .typeRegular) <= limit else {
      throw DeviceFailure("Unexpectedly large backup metadata.")
    }
    return try Data(contentsOf: url)
  }

  static func plist(_ folder: URL, _ name: String) throws -> [String: Any] {
    let data = try metadata(folder.appending(path: name + ".plist"))
    guard let result = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] else {
      throw DeviceFailure("Invalid \(name).plist. Select the individual backup folder in MobileSync/Backup.")
    }
    return result
  }

  static func isTrue(_ value: Any?) -> Bool {
    guard let number = value as? NSNumber else { return false }
    return CFGetTypeID(number) == CFBooleanGetTypeID() && number.boolValue
  }

  static func identity(_ folder: URL, expected: String? = nil) throws -> DeviceIdentity {
    _ = try requireType(folder, .typeDirectory)
    let info = try plist(folder, "Info")
    guard let id = (info["Target Identifier"] ?? info["Unique Identifier"]) as? String,
      DeviceIdentity.valid(id),
      [expected, info["Unique Identifier"] as? String].compactMap({ $0 }).allSatisfy({
        $0.lowercased() == id.lowercased()
      })
    else { throw DeviceFailure("The backup has an invalid or mismatched device identifier.") }
    let status = try plist(folder, "Status")
    guard status["SnapshotState"] as? String == "finished" else { throw DeviceFailure("This backup is incomplete.") }
    let manifest = try plist(folder, "Manifest")
    guard isTrue(manifest["IsEncrypted"]),
      (manifest["BackupKeyBag"] as? Data)?.isEmpty == false, (manifest["ManifestKey"] as? Data)?.isEmpty == false
    else { throw DeviceFailure("Only encrypted backups are supported. Enable Encrypt local backup in Finder first.") }
    let db = folder.appending(path: "Manifest.db")
    guard try requireType(db, .typeRegular) > 0 else { throw DeviceFailure("The backup manifest is empty.") }
    let handle = try FileHandle(forReadingFrom: db)
    defer { try? handle.close() }
    guard try handle.read(upToCount: 16) != Data("SQLite format 3\0".utf8) else {
      throw DeviceFailure("The backup manifest appears to be unencrypted.")
    }
    let shards = try manager.contentsOfDirectory(atPath: folder.path)
    let hasPayload = try shards.contains { shard in
      guard shard.wholeMatch(of: /[a-fA-F0-9]{2}/) != nil else { return false }
      let directory = folder.appending(path: shard)
      _ = try requireType(directory, .typeDirectory)
      return try manager.contentsOfDirectory(atPath: directory.path).contains { file in
        guard file.wholeMatch(of: /[a-fA-F0-9]{40}/) != nil,
          file.lowercased().hasPrefix(shard.lowercased())
        else { return false }
        return try requireType(directory.appending(path: file), .typeRegular) > 0
      }
    }
    guard hasPayload else { throw DeviceFailure("No iPhone or iPad backup data was found.") }
    return DeviceIdentity(
      id: id, name: info["Device Name"] as? String ?? info["Display Name"] as? String ?? "Apple device",
      model: info["Product Type"] as? String, version: info["Product Version"] as? String,
      backupDate: status["Date"] as? Date ?? info["Last Backup Date"] as? Date)
  }

  static func inventory(_ root: URL, sealed: Bool = false, streamed: Bool = false) throws -> DeviceInventory {
    let hashesName = "futo-iphone.digests"
    let hashes: FileHandle?
    if streamed {
      let url = root.appending(path: hashesName)
      _ = try requireType(url, .typeRegular)
      hashes = try FileHandle(forReadingFrom: url)
    } else {
      hashes = nil
    }
    defer { try? hashes?.close() }
    var digest = SHA256()
    var files = 0
    var bytes: Int64 = 0
    func visit(_ url: URL, _ relative: String) throws {
      try Task.checkCancellation()
      var before = stat()
      guard lstat(url.path, &before) == 0 else { throw DeviceFailure("A backup file is missing or unreadable.") }
      switch before.st_mode & S_IFMT {
      case S_IFDIR:
        if !relative.isEmpty { digest.update(data: Data("D\(relative)\0".utf8)) }
        for name in try manager.contentsOfDirectory(atPath: url.path).sorted() {
          if sealed && relative.isEmpty && (name == record || (streamed && name == hashesName)) { continue }
          try autoreleasepool {
            try visit(url.appending(path: name), relative.isEmpty ? name : "\(relative)/\(name)")
          }
        }
      case S_IFREG:
        guard !relative.isEmpty else { throw DeviceFailure("Choose a backup directory.") }
        digest.update(data: Data("F\(relative)\0".utf8))
        withUnsafeBytes(of: UInt64(before.st_size).bigEndian) { digest.update(bufferPointer: $0) }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var read: Int64 = 0
        var fileHash = SHA256()
        while let data = try handle.read(upToCount: 1024 * 1024), !data.isEmpty {
          try Task.checkCancellation()
          if streamed { fileHash.update(data: data) } else { digest.update(data: data) }
          read += Int64(data.count)
        }
        guard read == before.st_size else { throw DeviceFailure("Incomplete read while verifying this backup.") }
        if let hashes {
          let computed = Data(fileHash.finalize())
          guard try hashes.read(upToCount: 32) == computed else {
            throw DeviceFailure("A streamed file differs from the original.")
          }
          digest.update(data: computed)
        }
        files += 1
        bytes += read
      default: throw DeviceFailure("The backup contains a link or special file.")
      }
      var after = stat()
      guard lstat(url.path, &after) == 0, before.st_ino == after.st_ino, before.st_size == after.st_size,
        before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec,
        before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec
      else { throw DeviceFailure("The backup changed during verification. Wait for it to finish and try again.") }
    }
    try visit(root, "")
    if let hashes, let extra = try hashes.read(upToCount: 1), !extra.isEmpty {
      throw DeviceFailure("Unexpected file digest in stream.")
    }
    return DeviceInventory(
      format: streamed ? "futo-iphone-v2" : "futo-iphone-v1", files: files, bytes: bytes,
      sha256: digest.finalize().map { String(format: "%02x", $0) }.joined())
  }

  static func deviceFolder(_ ready: URL) throws -> URL {
    _ = try requireType(ready, .typeDirectory)
    let mobile = ready.appending(path: "MobileSync")
    _ = try requireType(mobile, .typeDirectory)
    let parent = mobile.appending(path: "Backup")
    _ = try requireType(parent, .typeDirectory)
    let folders = try manager.contentsOfDirectory(atPath: parent.path)
    guard folders.count == 1, let name = folders.first, DeviceIdentity.valid(name) else {
      throw DeviceFailure("Expected a single iPhone or iPad backup.")
    }
    return parent.appending(path: name)
  }

  static func verify(_ ready: URL) throws -> (DeviceIdentity, DeviceInventory) {
    let folder = try deviceFolder(ready)
    let device = try identity(folder, expected: folder.lastPathComponent)
    let expected = try JSONDecoder().decode(
      DeviceInventory.self, from: metadata(ready.appending(path: record), limit: 4096))
    guard try inventory(ready, sealed: true, streamed: expected.format == "futo-iphone-v2") == expected else {
      throw DeviceFailure("Integrity check failed. Files differ from the saved backup.")
    }
    return (device, expected)
  }
}
