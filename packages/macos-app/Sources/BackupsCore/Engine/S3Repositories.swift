import Foundation

public struct S3RepositoryMetadata: Equatable, Sendable {
  public var name: String?
  public var connectionType: String?

  public init(name: String? = nil, connectionType: String? = nil) {
    self.name = name
    self.connectionType = connectionType
  }

  public init(parsing data: Data?) {
    let object = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
    self.init(name: object["name"] as? String, connectionType: object["connectionType"] as? String)
  }

  public static func merged(_ existing: Data?, name: String, connectionType: String) throws -> Data {
    var object = existing.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
    object["name"] = name
    object["connectionType"] = connectionType
    return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  }
}

public struct S3Repositories: Sendable {
  private let client: S3Client

  public init(client: S3Client) {
    self.client = client
  }

  private var storage: S3Storage { client.storage }

  public func list() async throws -> [RemoteRepository] {
    let listPrefix = storage.listPrefix
    let ids = try await client.commonPrefixes(under: listPrefix).compactMap { prefix -> String? in
      guard prefix.hasPrefix(listPrefix), prefix.hasSuffix("/") else { return nil }
      let id = String(prefix.dropFirst(listPrefix.count).dropLast())
      return id.isEmpty || id.contains("/") ? nil : id
    }
    let client = client
    let storage = storage
    let metadata = try await withThrowingTaskGroup(of: (String, S3RepositoryMetadata).self) { group in
      for id in ids {
        group.addTask {
          (id, S3RepositoryMetadata(parsing: try await client.object(storage.metadataKey(id))))
        }
      }
      var collected: [String: S3RepositoryMetadata] = [:]
      for try await (id, value) in group {
        collected[id] = value
      }
      return collected
    }
    return ids.map { id in
      let value = metadata[id] ?? S3RepositoryMetadata()
      return RemoteRepository(id: id, name: value.name ?? id, worm: false, connectionType: value.connectionType)
    }
  }

  public func writeMetadata(repositoryId: String, name: String, connectionType: String) async throws {
    let key = storage.metadataKey(repositoryId)
    let existing = try await client.object(key)
    try await client.putObject(
      key, data: try S3RepositoryMetadata.merged(existing, name: name, connectionType: connectionType),
      contentType: "application/json")
  }

  public func delete(repositoryId: String) async throws {
    guard !repositoryId.isEmpty, !repositoryId.contains("/") else { throw EngineError.noRepository }
    try await client.deleteObjects(under: storage.repositoryPrefix(repositoryId))
  }
}
