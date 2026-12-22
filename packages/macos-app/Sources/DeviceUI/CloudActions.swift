import AppKit
import BackupsCore

extension DeviceModel {
  func signIn(consentedAt: Date) {
    run("Sign in to FUTO Cloud", cloudTask: true) {
      let id = self.generation
      let result = try await self.cloud.signIn { [weak self] authorization in
        Task { @MainActor in
          guard let self, id == self.generation else { return }
          self.loginCode = authorization.userCode
          if let url = URL(string: authorization.verificationUriComplete ?? authorization.verificationUri),
            url.scheme == "https"
          {
            self.loginURL = url
            NSWorkspace.shared.open(url)
          }
        }
      }
      self.cloud.telemetryConsentedAt = consentedAt
      self.defaults.set(consentedAt, forKey: "deviceConsent")
      self.defaults.set(true, forKey: "connected")
      self.hasLogin = true
      try await self.connect(result)
      return "Signed in as \(result.user.email)."
    }
  }

  func signOut() {
    run("Sign out", cloudTask: true) {
      self.automaticRepositories = []
      self.unlocked = []
      self.account = nil
      self.repository = nil
      self.snapshots = []
      self.hasLogin = false
      self.defaults.removeObject(forKey: "activeRepository")
      self.cloud.telemetryConsentedAt = nil
      self.defaults.removeObject(forKey: "deviceConsent")
      self.defaults.removeObject(forKey: "connected")
      try await self.cloud.signOut()
      return "Signed out. Local backups and saved recovery keys remain on this Mac."
    }
  }

  func refreshCloud() {
    run("Refresh FUTO Cloud", cloudTask: true) {
      try await self.connect(self.cloud.refresh())
      return "FUTO Cloud is up to date."
    }
  }

  private func connect(_ result: DeviceAccount) async throws {
    try Task.checkCancellation()
    unlocked = Set(
      result.repositories.compactMap { repo in
        (try? cloud.savedKey(repo)) == nil ? nil : repo.id
      })
    account = result
    let stored = defaults.string(forKey: "activeRepository")
    guard let selected = result.repositories.first(where: { $0.id == stored }),
      try cloud.savedKey(selected) != nil
    else {
      repository = nil
      snapshots = []
      return
    }
    try await select(selected)
  }

  private func select(_ selected: RemoteRepository) async throws {
    let items = try await cloud.snapshots(selected)
    try Task.checkCancellation()
    unlocked.insert(selected.id)
    repository = selected
    defaults.set(selected.id, forKey: "activeRepository")
    snapshots = items
  }

  func create(for device: ConnectedDevice, key: String, confirmation: String) {
    run("Create encrypted repository", cloudTask: true) {
      let repo = try await self.cloud.create(for: device.id, key: key, confirmation: confirmation)
      try Task.checkCancellation()
      if let account = self.account {
        self.account = DeviceAccount(
          user: account.user, repositories: account.repositories.filter { $0.id != repo.id } + [repo])
      }
      try await self.select(repo)
      return "Cloud storage is ready. Choose Stream to Cloud in Devices."
    }
  }

  func open(_ repo: RemoteRepository, key: String?) {
    run("Open repository", cloudTask: true) {
      if let key { try await self.cloud.unlock(repo, input: key) }
      try await self.select(repo)
      return "Opened \(repo.name)."
    }
  }

  func stream(_ device: ConnectedDevice, to repositoryID: String, full: Bool = false, resume: DeviceUpload? = nil) {
    run("Stream \(device.name) to FUTO Cloud", cloudTask: true) {
      let target =
        resume == nil
        ? self.destination(device.id) : self.account?.repositories.first(where: { $0.id == resume?.repository })
      guard let repo = target, repo.id == repositoryID, self.unlocked.contains(repo.id)
      else {
        throw DeviceFailure("Open the selected device repository in FUTO Cloud to stream this backup.")
      }
      var cache = resume
      if resume == nil {
        guard !self.pending.contains(where: { $0.device.id == device.id }) else {
          throw DeviceFailure("Finish the cached upload for this device before starting another cloud backup.")
        }
        self.setPhase("Checking device trust and encryption")
        try await self.tools.preflight(device)
        if self.cacheUploads && self.libraryError == nil {
          cache = try await self.library.beginUpload(device, repository: repo.id)
        }
      }
      let id = self.generation
      self.received = 0
      self.cached = 0
      self.uploaded = 0
      self.setPhase(resume == nil ? "Preparing stream to \(repo.name)" : "Resuming upload to \(repo.name)")
      let receipt: CloudReceipt
      do {
        receipt = try await self.cloud.stream(
          device, full: full, to: repo, settings: self.preferences(), cache: cache, resume: resume != nil
        ) { [weak self] update in
          Task { @MainActor in
            guard let self, id == self.generation else { return }
            self.received = max(self.received, update.received)
            self.cached = max(self.cached, update.cached ?? 0)
            self.uploaded = max(self.uploaded, update.uploaded ?? 0)
            if update.retrying == true || update.uploadDelayed == true {
              self.setPhase("Retrying the cloud connection…")
            } else if update.spilled == true {
              self.setPhase("Low disk space. Streaming new data directly to FUTO Cloud.")
            } else {
              var parts = ["\(size(self.uploaded)) uploaded to FUTO"]
              if self.received > 0 { parts.append("\(size(self.received)) received") }
              if self.cached > 0 { parts.append("\(size(self.cached)) cached") }
              self.setPhase(parts.joined(separator: " · "))
            }
          }
        }
      } catch {
        if let cache { try? await self.library.finishUpload(cache, confirmed: nil) }
        throw error
      }
      if let cache { try await self.library.finishUpload(cache, confirmed: receipt) }
      self.setPhase("Refreshing cloud snapshots")
      if self.repository?.id == repo.id, let items = try? await self.cloud.snapshots(repo), !Task.isCancelled {
        self.snapshots = items
      }
      let added = receipt.added.map { " Added \(size($0)) to the repository." } ?? ""
      return "Saved \(device.name) to \(repo.name).\(added) No local backup was kept."
    }
  }

  func uploadCopy(_ copy: DeviceCopy, _ repo: RemoteRepository) async throws -> String {
    setPhase("Verifying before upload")
    let updated = try await cloud.upload(copy, from: library, to: repo, settings: preferences(), activity: activity())
    setPhase("Refreshing snapshots")
    if repository?.id == repo.id, let items = try? await cloud.snapshots(repo), !Task.isCancelled { snapshots = items }
    let added = updated.cloud?.added.map { " Added \(size($0)) to the repository." } ?? ""
    return "Uploaded \(copy.device.name).\(added)"
  }

  func upload(_ copy: DeviceCopy, to repo: RemoteRepository) {
    run("Upload \(copy.device.name)", cloudTask: true) { try await self.uploadCopy(copy, repo) }
  }

  func recover(_ snapshot: Snapshot, from repo: RemoteRepository) {
    run("Restore cloud backup", cloudTask: true) {
      let copy = try await self.cloud.recover(snapshot, from: repo, into: self.library, activity: self.activity())
      self.page = .copies
      return "Restored and verified \(copy.device.name). Export the backup to use it with Finder."
    }
  }
}
