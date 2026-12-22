import Foundation

public struct DeviceCopy: Codable, Identifiable, Sendable, Equatable {
  public enum Source: String, Codable, Sendable {
    case finder = "Finder"
    case usb = "USB"
    case wifi = "Wi-Fi"
    case cloud = "FUTO Cloud"
  }

  public let id: UUID
  public let created: Date
  public let device: DeviceIdentity
  public let source: Source
  public let inventory: DeviceInventory
  public var cloud: CloudReceipt?
}

public struct CloudReceipt: Codable, Sendable, Equatable {
  public let repository: String
  public let snapshot: String
  public let added: Int64?
  public init(repository: String, snapshot: String, added: Int64?) {
    self.repository = repository
    self.snapshot = snapshot
    self.added = added
  }
}

public actor DeviceLibrary {
  public nonisolated let root: URL
  private let now: @Sendable () -> Date
  private let manager = FileManager.default
  private let tools: DeviceTools
  private let permissions: [FileAttributeKey: Any] = [.posixPermissions: 0o700]

  public init(root: URL, tools: DeviceTools = DeviceTools(), now: @escaping @Sendable () -> Date = { Date() }) {
    self.root = root
    self.tools = tools
    self.now = now
  }

  private func prepare() throws {
    if !manager.fileExists(atPath: root.path) {
      try manager.createDirectory(at: root, withIntermediateDirectories: false, attributes: permissions)
    }
    _ = try DeviceArchive.requireType(root, .typeDirectory)
    let attributes = try manager.attributesOfItem(atPath: root.path)
    guard (attributes[.ownerAccountID] as? NSNumber)?.uint32Value == geteuid(),
      let mode = (attributes[.posixPermissions] as? NSNumber)?.intValue, mode & 0o077 == 0
    else { throw DeviceFailure("Choose a private library on a Mac-formatted volume with permissions enabled.") }
  }

  public func catalog() throws -> (copies: [DeviceCopy], unreadable: Int) {
    try prepare()
    let entries = try manager.contentsOfDirectory(atPath: root.path).compactMap(UUID.init(uuidString:))
    let copies = entries.compactMap { try? read($0) }.sorted { $0.created > $1.created }
    return (copies, entries.count - copies.count)
  }

  public func list() throws -> [DeviceCopy] { try catalog().copies }

  private func read(_ id: UUID) throws -> DeviceCopy {
    let folder = root.appending(path: id.uuidString)
    _ = try DeviceArchive.requireType(folder, .typeDirectory)
    let data = try DeviceArchive.metadata(folder.appending(path: "metadata.json"), limit: 1024 * 1024)
    let copy = try JSONDecoder().decode(DeviceCopy.self, from: data)
    guard copy.id == id, DeviceIdentity.valid(copy.device.id) else { throw DeviceFailure("Invalid library entry.") }
    return copy
  }

  private func save(_ copy: DeviceCopy, in folder: URL) throws {
    try JSONEncoder().encode(copy).write(to: folder.appending(path: "metadata.json"), options: .atomic)
  }

  public func record(_ receipt: CloudReceipt, for id: UUID) throws -> DeviceCopy {
    try prepare()
    var copy = try read(id)
    copy.cloud = receipt
    try save(copy, in: root.appending(path: id.uuidString))
    return copy
  }

  public func verified(_ copy: DeviceCopy) throws -> URL {
    try prepare()
    let current = try read(copy.id)
    let ready = root.appending(path: copy.id.uuidString).appending(path: "ready")
    let (device, inventory) = try DeviceArchive.verify(ready)
    guard device == current.device, inventory == current.inventory, copy.inventory == current.inventory else {
      throw DeviceFailure("Backup contents do not match the library record.")
    }
    return ready
  }

  private func stage() throws -> URL {
    try prepare()
    let staging = root.appending(path: ".incoming-" + UUID().uuidString)
    try manager.createDirectory(at: staging, withIntermediateDirectories: false, attributes: permissions)
    return staging
  }

  private func commit(_ staging: URL, source: DeviceCopy.Source, expected: String?, receipt: CloudReceipt? = nil) throws
    -> DeviceCopy
  {
    let ready = staging.appending(path: "ready")
    let device: DeviceIdentity
    let inventory: DeviceInventory
    if source == .cloud {
      (device, inventory) = try DeviceArchive.verify(ready)
    } else {
      let folder = try DeviceArchive.deviceFolder(ready)
      device = try DeviceArchive.identity(folder, expected: expected)
      guard folder.lastPathComponent.lowercased() == device.id.lowercased() else {
        throw DeviceFailure("The device ID changed during backup.")
      }
      inventory = try DeviceArchive.inventory(ready)
      try JSONEncoder().encode(inventory).write(
        to: ready.appending(path: DeviceArchive.record), options: .withoutOverwriting)
    }
    try Task.checkCancellation()
    let copy = DeviceCopy(
      id: UUID(), created: now(), device: device, source: source, inventory: inventory, cloud: receipt)
    try save(copy, in: staging)
    try manager.moveItem(at: staging, to: root.appending(path: copy.id.uuidString))
    return copy
  }

  private func disjoint(_ url: URL) throws {
    let a = root.resolvingSymlinksInPath().standardizedFileURL.path.lowercased() + "/"
    let b = url.resolvingSymlinksInPath().standardizedFileURL.path.lowercased() + "/"
    guard !a.hasPrefix(b), !b.hasPrefix(a) else { throw DeviceFailure("Choose a location outside this library.") }
  }

  public func importFinder(_ source: URL) throws -> DeviceCopy {
    try disjoint(source)
    let device = try DeviceArchive.identity(source)
    let before = try DeviceArchive.inventory(source)
    let staging = try stage()
    defer { try? manager.removeItem(at: staging) }
    let parent = staging.appending(path: "ready/" + DeviceArchive.base)
    try manager.createDirectory(at: parent, withIntermediateDirectories: true, attributes: permissions)
    let target = parent.appending(path: device.id)
    try manager.copyItem(at: source, to: target)
    guard try DeviceArchive.inventory(target) == before, try DeviceArchive.inventory(source) == before else {
      throw DeviceFailure("The Finder backup changed during import. Try again after Finder finishes.")
    }
    return try commit(staging, source: .finder, expected: device.id)
  }

  public func capture(
    _ device: ConnectedDevice, incremental: Bool = true,
    phase: @Sendable (String) -> Void = { _ in }
  ) async throws -> DeviceCopy {
    phase("Checking trust and encryption")
    try await tools.preflight(device)
    let staging = try stage()
    defer { try? manager.removeItem(at: staging) }
    let base = staging.appending(path: "ready/" + DeviceArchive.base)
    try manager.createDirectory(at: base, withIntermediateDirectories: true, attributes: permissions)
    let target = base.appending(path: device.id)
    var previousStatus: Data?
    if incremental,
      let previous = try list().first(where: {
        $0.device.id.lowercased() == device.id.lowercased() && ($0.source == .usb || $0.source == .wifi)
      })
    {
      phase("Verifying the previous backup")
      let source = try DeviceArchive.deviceFolder(verified(previous))
      previousStatus = try DeviceArchive.metadata(source.appending(path: "Status.plist"))
      phase("Preparing an incremental backup")
      if clonefile(source.path, target.path, 0) != 0 {
        guard errno == ENOTSUP || errno == EXDEV else {
          throw DeviceFailure("Couldn’t clone the previous backup. Check available disk space.")
        }
        try manager.copyItem(at: source, to: target)
      }
    }
    try Task.checkCancellation()
    phase("Backing up • Approve on your device if prompted")
    try await tools.capture(device, into: base)
    try Task.checkCancellation()
    let folder = try DeviceArchive.deviceFolder(staging.appending(path: "ready"))
    guard try DeviceArchive.metadata(folder.appending(path: "Status.plist")) != previousStatus else {
      throw DeviceFailure("The device did not produce a new backup.")
    }
    phase("Verifying and saving")
    return try commit(staging, source: device.wireless ? .wifi : .usb, expected: device.id)
  }

  public func recover(_ receipt: CloudReceipt, download: @Sendable (URL) async throws -> URL) async throws -> DeviceCopy
  {
    let staging = try stage()
    defer { try? manager.removeItem(at: staging) }
    let url = try await download(staging)
    guard url.standardizedFileURL.path == staging.appending(path: "ready").standardizedFileURL.path else {
      throw DeviceFailure("Unexpected restore location.")
    }
    return try commit(staging, source: .cloud, expected: nil, receipt: receipt)
  }

  public func export(_ copy: DeviceCopy, into parent: URL) throws -> URL {
    let ready = try verified(copy)
    let destination = parent.appending(path: "FUTO Recovery " + String(copy.id.uuidString.prefix(8)))
    try disjoint(destination)
    let staging = parent.appending(path: ".export-" + UUID().uuidString)
    try manager.createDirectory(at: staging, withIntermediateDirectories: false, attributes: permissions)
    defer { try? manager.removeItem(at: staging) }
    let temp = staging.appending(path: "ready")
    try manager.copyItem(at: ready, to: temp)
    guard try DeviceArchive.verify(temp).1 == copy.inventory else {
      throw DeviceFailure("The exported backup did not match.")
    }
    try Task.checkCancellation()
    try manager.moveItem(at: temp, to: destination)
    return destination.appending(path: DeviceArchive.base).appending(path: copy.device.id)
  }

  public func trash(_ copy: DeviceCopy) throws {
    try prepare()
    _ = try read(copy.id)
    try manager.trashItem(at: root.appending(path: copy.id.uuidString), resultingItemURL: nil)
  }
}

extension DeviceLibrary {
  public func beginUpload(_ device: ConnectedDevice, repository: String) throws -> DeviceUpload? {
    try prepare()
    guard DeviceIdentity.valid(device.id), !repository.isEmpty else {
      throw DeviceFailure("Invalid upload destination.")
    }
    let free = try root.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity ?? 0
    guard free > (5 << 30) + (128 << 20) else { return nil }
    let folder = root.appending(path: ".upload-" + UUID().uuidString)
    try manager.createDirectory(at: folder, withIntermediateDirectories: false, attributes: permissions)
    let metadata = DeviceUpload.Metadata(device: device, repository: repository)
    do {
      try JSONEncoder().encode(metadata).write(to: folder.appending(path: "request.json"), options: .atomic)
      return DeviceUpload(directory: folder, metadata: metadata)
    } catch {
      try? manager.removeItem(at: folder)
      throw error
    }
  }

  public func pendingUploads(recoverInterrupted: Bool = false) throws -> [DeviceUpload] {
    try uploadCatalog(recoverInterrupted: recoverInterrupted).uploads
  }

  public func uploadCatalog(recoverInterrupted: Bool = false) throws -> (uploads: [DeviceUpload], unreadable: Int) {
    try prepare()
    var unreadable = 0
    let uploads = try manager.contentsOfDirectory(atPath: root.path).compactMap { name -> DeviceUpload? in
      guard name.hasPrefix(".upload-"), UUID(uuidString: String(name.dropFirst(8))) != nil else { return nil }
      do {
        return try readUpload(name, recoverInterrupted: recoverInterrupted)
      } catch {
        unreadable += 1
        return nil
      }
    }
    return (uploads, unreadable)
  }

  private func readUpload(_ name: String, recoverInterrupted: Bool) throws -> DeviceUpload? {
    let folder = root.appending(path: name)
    _ = try DeviceArchive.requireType(folder, .typeDirectory)
    let requestPath = folder.appending(path: "request.json")

    let raw = try DeviceArchive.metadata(requestPath, limit: 65536)
    let request = try JSONDecoder().decode(DeviceUpload.Metadata.self, from: raw)
    guard DeviceIdentity.valid(request.device.id), !request.repository.isEmpty else {
      throw DeviceFailure("Invalid cached upload.")
    }
    let upload = DeviceUpload(directory: folder, metadata: request)
    guard manager.fileExists(atPath: upload.marker.path) else {
      if recoverInterrupted {
        try finishUpload(upload, confirmed: nil)
      }
      return nil
    }
    _ = try upload.receipt()
    return upload
  }

  public func discardUpload(_ upload: DeviceUpload) throws {
    try prepare()
    let name = upload.directory.lastPathComponent
    guard upload.directory.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path,
      name.hasPrefix(".upload-"), UUID(uuidString: String(name.dropFirst(8))) != nil,
      let saved = try readUpload(name, recoverInterrupted: false),
      saved.repository == upload.repository, saved.device.id == upload.device.id
    else { throw DeviceFailure("This saved upload is no longer available.") }
    try manager.removeItem(at: saved.directory)
  }

  public func finishUpload(_ upload: DeviceUpload, confirmed: CloudReceipt?) throws {
    try prepare()
    guard upload.directory.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path else {
      throw DeviceFailure("The upload belongs to another device library.")
    }
    if let confirmed {
      guard confirmed.repository == upload.repository, try upload.receipt().snapshot == confirmed.snapshot else {
        throw DeviceFailure("The cloud recovery point did not match the cached backup.")
      }
    } else if manager.fileExists(atPath: upload.marker.path) {
      return
    }
    try manager.removeItem(at: upload.directory)
  }
}
