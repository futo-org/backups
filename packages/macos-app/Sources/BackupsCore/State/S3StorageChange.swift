import Foundation
import Observation

public enum S3StorageChangeResult: Equatable, Sendable {
  case changed(S3Storage)
  case busy
  case invalid(S3SettingsError)
  case failed(String)
}

@MainActor
@Observable
public final class S3StorageChange {
  public private(set) var isChanging = false
  @ObservationIgnored private let vault: SecretVault

  public init(vault: SecretVault) {
    self.vault = vault
  }

  public func change(
    to draft: S3StorageDraft, canChange: () -> Bool, apply: (S3Storage) -> Void
  ) async -> S3StorageChangeResult {
    guard !isChanging, canChange() else { return .busy }
    isChanging = true
    defer { isChanging = false }
    let storage: S3Storage
    let previous = try? await vault.get(.s3SecretAccessKey)
    do {
      storage = try draft.storage()
      try await vault.set(try draft.secret(stored: previous ?? nil), for: .s3SecretAccessKey)
    } catch let error as S3SettingsError {
      return .invalid(error)
    } catch {
      return .failed(error.localizedDescription)
    }
    guard canChange() else {
      await restore(previous)
      return .busy
    }
    apply(storage)
    return .changed(storage)
  }

  private func restore(_ previous: String??) async {
    guard let previous else { return }
    if let previous {
      try? await vault.set(previous, for: .s3SecretAccessKey)
    } else {
      try? await vault.delete(.s3SecretAccessKey)
    }
  }
}
