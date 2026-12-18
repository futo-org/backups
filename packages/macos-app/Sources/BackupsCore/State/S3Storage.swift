import Foundation

public struct S3Storage: Codable, Equatable, Hashable, Sendable {
  public static let defaultRegion = "us-east-1"
  public static let defaultConnections = 5
  public static let metadataFileName = "futo-backups.json"

  public var endpoint: URL
  public var region: String
  public var bucket: String
  public var prefix: String
  public var accessKeyId: String
  public var insecureTls: Bool

  public init(
    endpoint: URL, region: String = "", bucket: String, prefix: String = "", accessKeyId: String,
    insecureTls: Bool = false
  ) {
    self.endpoint = endpoint
    self.region = region
    self.bucket = bucket
    self.prefix = prefix
    self.accessKeyId = accessKeyId
    self.insecureTls = insecureTls
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    endpoint = try container.decode(URL.self, forKey: .endpoint)
    region = try container.decode(String.self, forKey: .region)
    bucket = try container.decode(String.self, forKey: .bucket)
    prefix = try container.decode(String.self, forKey: .prefix)
    accessKeyId = try container.decode(String.self, forKey: .accessKeyId)
    insecureTls = try container.decodeIfPresent(Bool.self, forKey: .insecureTls) ?? false
  }

  public var signingRegion: String { region.isEmpty ? Self.defaultRegion : region }

  public var listPrefix: String { prefix.isEmpty ? "" : prefix + "/" }

  public func repositoryPrefix(_ repositoryId: String) -> String { listPrefix + repositoryId + "/" }

  public func metadataKey(_ repositoryId: String) -> String {
    repositoryPrefix(repositoryId) + Self.metadataFileName
  }

  public func resticRepository(_ repositoryId: String) -> String {
    let path = S3Signer.encode(bucket) + "/" + S3Signer.encodePath(String(repositoryPrefix(repositoryId).dropLast()))
    return "s3:" + endpoint.absoluteString + "/" + path
  }

  public var destinationKey: String { "s3:" + locationParts.joined(separator: "/") }

  public var location: String { prefix.isEmpty ? bucket : bucket + "/" + prefix }

  public var hostDisplayName: String {
    guard let host = endpoint.host() else { return endpoint.absoluteString }
    return endpoint.port.map { "\(host):\($0)" } ?? host
  }

  private var locationParts: [String] {
    [endpoint.absoluteString, bucket] + (prefix.isEmpty ? [] : [prefix])
  }
}

public enum S3SettingsError: Error, Equatable, Sendable {
  case invalidEndpoint
  case missingBucket
  case missingAccessKeyId
  case missingSecretAccessKey
  case relativePrefix
  case controlCharacterInPrefix

  public var message: String {
    switch self {
    case .invalidEndpoint: "Enter the endpoint as a web address, such as https://s3.example.com."
    case .missingBucket: "Enter a bucket name."
    case .missingAccessKeyId: "Enter an access key ID."
    case .missingSecretAccessKey: "Enter a secret access key."
    case .relativePrefix: "The folder cannot contain . or .. as a part of its path."
    case .controlCharacterInPrefix: "The folder cannot contain control characters."
    }
  }
}

public struct S3StorageDraft: Equatable, Sendable {
  public var endpoint = ""
  public var region = ""
  public var bucket = ""
  public var prefix = ""
  public var accessKeyId = ""
  public var secretAccessKey = ""
  public var insecureTls = false

  public init() {}

  public init(_ storage: S3Storage) {
    endpoint = storage.endpoint.absoluteString
    region = storage.region
    bucket = storage.bucket
    prefix = storage.prefix
    accessKeyId = storage.accessKeyId
    insecureTls = storage.insecureTls
  }

  public var usesPlainHttp: Bool {
    endpoint.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("http://")
  }

  public func storage() throws(S3SettingsError) -> S3Storage {
    let endpoint = try Self.normalizedEndpoint(endpoint)
    let bucket = bucket.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !bucket.isEmpty else { throw .missingBucket }
    let accessKeyId = accessKeyId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !accessKeyId.isEmpty else { throw .missingAccessKeyId }
    return S3Storage(
      endpoint: endpoint,
      region: region.trimmingCharacters(in: .whitespacesAndNewlines),
      bucket: bucket,
      prefix: try Self.canonicalPrefix(prefix),
      accessKeyId: accessKeyId,
      insecureTls: insecureTls && endpoint.scheme == "https")
  }

  static func canonicalPrefix(_ input: String) throws(S3SettingsError) -> String {
    let trimmed = input.trimmingCharacters(in: CharacterSet(charactersIn: "/").union(.whitespacesAndNewlines))
    guard !trimmed.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
      throw .controlCharacterInPrefix
    }
    let segments = trimmed.split(separator: "/")
    guard !segments.contains(where: { $0 == "." || $0 == ".." }) else { throw .relativePrefix }
    return segments.joined(separator: "/")
  }

  public func secret(stored: String?) throws(S3SettingsError) -> String {
    let entered = secretAccessKey.trimmingCharacters(in: .whitespacesAndNewlines)
    if !entered.isEmpty {
      return entered
    }
    guard let stored, !stored.isEmpty else { throw .missingSecretAccessKey }
    return stored
  }

  static func normalizedEndpoint(_ input: String) throws(S3SettingsError) -> URL {
    var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    while text.hasSuffix("/") {
      text.removeLast()
    }
    if !text.isEmpty, !text.contains("://") {
      text = "https://" + text
    }
    guard let components = URLComponents(string: text),
      let scheme = components.scheme?.lowercased(), scheme == "https" || scheme == "http",
      let host = components.host?.lowercased(), !host.isEmpty,
      components.path.isEmpty, components.query == nil, components.fragment == nil,
      components.user == nil, components.password == nil
    else { throw .invalidEndpoint }
    var normalized = URLComponents()
    normalized.scheme = scheme
    normalized.host = host
    normalized.port = components.port
    guard let url = normalized.url else { throw .invalidEndpoint }
    return url
  }
}
