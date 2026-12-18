import BackupsCore
import SwiftUI

struct AddDestinationView: View {
  @Environment(AppModel.self) private var model
  let destination: Destination
  @State private var choosingS3 = false

  var body: some View {
    DestinationSetupPage(
      title: destination == .s3 ? "Also back up to your own S3 storage?" : "Also back up to FUTO Backups?",
      subtitle: destination == .s3
        ? "Keep a second copy in any S3-compatible bucket. Both backups use the same recovery key."
        : "Keep a second copy on FUTO Cloud. Both backups use the same recovery key."
    ) {
      content
    }
  }

  @ViewBuilder
  private var content: some View {
    if choosingS3 {
      S3StorageForm(
        cancelTitle: "Back", confirmTitle: "Continue", cancel: { choosingS3 = false }, saved: { choosingS3 = false })
    } else {
      switch model.login {
      case .idle:
        VStack(spacing: 12) {
          Button(destination == .s3 ? "Use Your Own S3 Storage" : "Sign In") {
            if destination == .s3 { choosingS3 = true } else { model.startLogin() }
          }
          .buttonStyle(.borderedProminent)
          .tint(Brand.fill)
          .controlSize(.extraLarge)
          .keyboardShortcut(.defaultAction)
          Button("Not Now") { model.dismissOtherDestinationOffer() }
            .buttonStyle(.link)
            .font(.system(size: 12))
          Text("You can add it later in Settings.")
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
        }
      case .failed(let message):
        VStack(spacing: 12) {
          LoginFailure(message: message)
          Button("Try Again") { model.retryAddingDestination() }
            .buttonStyle(.borderedProminent)
            .tint(Brand.fill)
          Button("Not Now") { model.dismissOtherDestinationOffer() }
            .buttonStyle(.link)
            .font(.system(size: 12))
        }
      case .waiting, .finishing:
        LoginProgress()
      }
    }
  }
}

struct PendingSetupView: View {
  @Environment(AppModel.self) private var model
  let destination: Destination

  var body: some View {
    DestinationSetupPage(
      title: destination == .s3 ? "Adding your own S3 storage" : "Adding FUTO Backups",
      subtitle: "Scheduled backups wait until this is finished or cancelled."
    ) {
      VStack(spacing: 12) {
        switch model.login {
        case .waiting, .finishing:
          LoginProgress()
        case .failed(let message):
          LoginFailure(message: message)
          retryButton
        case .idle:
          retryButton
        }
        Button("Cancel") { model.cancelDestinationSetup() }
          .buttonStyle(.link)
          .font(.system(size: 12))
      }
    }
  }

  private var retryButton: some View {
    Button("Try Again") { model.retrySetup() }
      .buttonStyle(.borderedProminent)
      .tint(Brand.fill)
      .keyboardShortcut(.defaultAction)
  }
}

private struct DestinationSetupPage<Content: View>: View {
  let title: String
  let subtitle: String
  @ViewBuilder let content: Content

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        AppGlyph(size: 72)
          .padding(.bottom, 22)
        Text(title)
          .font(.system(size: 24, weight: .bold, design: .rounded))
          .multilineTextAlignment(.center)
        Text(subtitle)
          .font(.system(size: 14))
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .frame(maxWidth: 420)
          .padding(.top, 8)
        content
          .padding(.top, 30)
      }
      .frame(maxWidth: 480)
      .padding(.horizontal, 40)
      .padding(.vertical, 56)
      .frame(maxWidth: .infinity)
    }
  }
}
