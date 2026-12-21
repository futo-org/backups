import Foundation

public struct SourceGuard: Sendable {
  let helper: any ResticExecuting
  let stateDirectory: URL

  public init(helper: any ResticExecuting, stateDirectory: URL) {
    self.helper = helper
    self.stateDirectory = stateDirectory
  }

  struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
  }

  func check(repositoryID: String, folders: [String], before: String) async throws -> String {
    let command = ResticInvocation(
      arguments: ["check-sources", stateDirectory.path, repositoryID, before] + folders, environment: [:])
    let result = try await helper.run(command) { _ in }
    let stamp = String(decoding: result.stdout, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    guard result.exitCode == 0, stamp.count == 64 else {
      throw Failure(message: result.stderr.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    return stamp
  }
}
