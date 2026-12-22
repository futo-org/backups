import Foundation
import Testing

@testable import BackupsCore

@Test func clientHeadersNameTheAppAndItsVersion() {
  let headers = ClientHeaders(appVersion: "1.2.3")
  #expect(headers.values == ["x-host-app": "macos", "x-host-version": "1.2.3"])
  #expect(headers.proxySetting == "x-host-app:macos,x-host-version:1.2.3")
}

@Test(arguments: [("1.2,3:4", "1.234"), ("1.0-beta+5", "1.0-beta+5"), ("dev\n", "dev"), ("versión 2", "versin2")])
func versionsCannotBreakTheProxysHeaderSetting(version: String, sent: String) {
  #expect(ClientHeaders(appVersion: version).values["x-host-version"] == sent)
}

@Test func anUnknownVersionIsLeftOut() {
  #expect(ClientHeaders(appVersion: "").proxySetting == "x-host-app:macos")
}

@Test func theEnvironmentPicksAFreePortAndTrimsTheAPIAddress() {
  let environment = ResticProxyEnvironment.connecting(
    to: URL(string: "https://server.example/api//")!, clientHeaders: ClientHeaders(appVersion: "1.2.3"))
  #expect(environment["RESTIC_PROXY_API_URL"] == "https://server.example/api")
  #expect(environment["RESTIC_PROXY_HOST"] == "127.0.0.1")
  #expect(environment["RESTIC_PROXY_PORT"] == "0")
  #expect(environment["RESTIC_PROXY_HEADERS"] == "x-host-app:macos,x-host-version:1.2.3")
}
