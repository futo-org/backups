import Foundation

public enum SpeedTestText {
  public static let notMeasured = "Not measured"
  public static let explanation =
    "Uploads test data, then downloads it. A test uses about 0.6 GB at 100 Mbps, and more on faster connections. It ignores your upload limit. Results are saved to your account, and FUTO support can see them."
  public static let backupsCanBeSlower =
    "Backups can be slower than this, because they also read and encrypt your files."
  public static let automaticNote =
    "FUTO Backups made this short check on its own. Start a test to compare more connections and share the result."

  public static func waiting(_ direction: SpeedTestDirection) -> String {
    switch direction {
    case .upload: "Waiting to test your upload speed"
    case .download: "Waiting to test your download speed"
    }
  }

  public static func testing(_ direction: SpeedTestDirection) -> String {
    switch direction {
    case .upload: "Testing your upload speed"
    case .download: "Testing your download speed"
    }
  }

  public static func queue(position: Int?, estimatedWaitSeconds: Int?) -> String {
    let place = position.map { $0 <= 1 ? "You are next in line." : "You are number \($0) in line." }
    let wait = estimatedWaitSeconds.flatMap { $0 > 0 ? "The wait is about \(duration(seconds: $0))." : nil }
    return [place, wait].compactMap { $0 }.joined(separator: " ")
  }

  public static func connections(_ count: Int) -> String {
    count == 1 ? "1 connection" : "\(count) connections"
  }

  public static func settingNotMeasured(_ connections: Int) -> String {
    "Backups now use \(self.connections(connections)), which this test did not measure."
  }

  static func duration(seconds: Int) -> String {
    guard seconds >= 60 else {
      return "\(max(1, (seconds + 4) / 5) * 5) seconds"
    }
    let minutes = Int((Double(seconds) / 60).rounded())
    return minutes == 1 ? "1 minute" : "\(minutes) minutes"
  }

  static func row(connections: Int, isCurrentSetting: Bool, upload: String, download: String?) -> String {
    let count = isCurrentSetting ? "\(self.connections(connections)), your setting" : self.connections(connections)
    let speeds = download.map { "upload \(upload), download \($0)" } ?? "upload \(upload)"
    return "\(count): \(speeds)"
  }
}
