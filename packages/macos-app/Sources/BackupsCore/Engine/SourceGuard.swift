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

  func checkRetention(
    repositoryID: String, folders: [String], excludes: [String], snapshotPaths: [String: String],
    context: ResticContext, summary: BackupSummary?
  ) async throws {
    guard let summary, let id = summary.snapshotId else {
      throw Failure(message: "Cannot verify the backup summary. Keeping previous snapshots.")
    }
    let selection = String(decoding: try JSONEncoder().encode(excludes), as: UTF8.self)
    var environment = ResticCommand.snapshots(context).environment
    environment["FUTO_SNAPSHOT_PATHS"] = String(decoding: try JSONEncoder().encode(snapshotPaths), as: UTF8.self)
    let command = ResticInvocation(
      arguments: [
        "check-retention", stateDirectory.path, repositoryID, selection, id, context.cacheDirectory.path,
        String(summary.totalFilesProcessed), String(summary.totalBytesProcessed),
      ] + folders, environment: environment)
    let result = try await helper.run(command) { _ in }
    guard result.exitCode == 0 else {
      throw Failure(message: result.stderr.trimmingCharacters(in: .whitespacesAndNewlines))
    }
  }

  func check(repositoryID: String, folders: [String], excludes: [String], before: String) async throws -> String {
    let command = ResticInvocation(
      arguments: ["check-sources", stateDirectory.path, repositoryID, before] + excludes.flatMap { ["--exclude", $0] }
        + folders, environment: [:])
    let result = try await helper.run(command) { _ in }
    let stamp = String(decoding: result.stdout, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    guard result.exitCode == 0, stamp.count == 64 else {
      throw Failure(message: result.stderr.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    return stamp
  }
}
