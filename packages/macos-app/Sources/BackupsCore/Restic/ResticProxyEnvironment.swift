import Foundation

public struct ClientHeaders: Equatable, Sendable {
  private let appVersion: String

  public init(appVersion: String) {
    self.appVersion = appVersion.filter { $0.isASCII && ($0.isLetter || $0.isNumber || ".-+_".contains($0)) }
  }

  public var values: [String: String] {
    var values = ["x-host-app": StructuredLog.client]
    if !appVersion.isEmpty {
      values["x-host-version"] = appVersion
    }
    return values
  }

  var proxySetting: String {
    values.sorted { $0.key < $1.key }.map { "\($0.key):\($0.value)" }.joined(separator: ",")
  }
}

enum ResticProxyEnvironment {
  static func standalone(clientHeaders: ClientHeaders) -> [String: String] {
    [
      "RESTIC_PROXY_HOST": "127.0.0.1",
      "RESTIC_PROXY_PORT": "0",
      "RESTIC_PROXY_HEADERS": clientHeaders.proxySetting,
      "LOG_FORMAT": "json",
      "LOG_LEVEL": "info",
      "HOME": NSHomeDirectory(),
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
    ]
  }

  static func connecting(to apiRoot: URL, clientHeaders: ClientHeaders) -> [String: String] {
    var environment = standalone(clientHeaders: clientHeaders)
    environment["RESTIC_PROXY_API_URL"] = apiURL(apiRoot)
    return environment
  }

  private static func apiURL(_ apiRoot: URL) -> String {
    var text = apiRoot.absoluteString
    while text.hasSuffix("/") {
      text.removeLast()
    }
    return text
  }
}
