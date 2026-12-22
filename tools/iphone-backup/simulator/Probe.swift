import CryptoKit
import SQLite3
import SwiftUI

struct Journal {
  let title: String
  let text: String
  let version: Int
  let digest: String

  static func load() throws -> Journal {
    let files = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let database = files.appendingPathComponent("notes.sqlite")
    let photo = files.appendingPathComponent("track.bin")
    let args = CommandLine.arguments
    let seed = args.contains("seed-one") ? 1 : args.contains("seed-two") ? 2 : 0
    var db: OpaquePointer?
    guard
      sqlite3_open_v2(
        database.path, &db,
        seed == 0 ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil)
        == SQLITE_OK
    else { throw CocoaError(.fileReadNoSuchFile) }
    defer { sqlite3_close(db) }
    if seed > 0 {
      let row =
        seed == 1
        ? "1,'The ridge','Reached the summit just as the rain cleared. The valley was still full of mist.'"
        : "2,'The descent','Followed the river down through the pines. Made it back to camp before dark.'"
      guard
        sqlite3_exec(
          db,
          "CREATE TABLE IF NOT EXISTS notes (revision INTEGER PRIMARY KEY, title TEXT, body TEXT); INSERT OR REPLACE INTO notes VALUES (\(row));",
          nil, nil, nil) == SQLITE_OK
      else { throw CocoaError(.fileWriteUnknown) }
      if seed == 1 {
        let bytes = Data((0..<65536).map { _ in UInt8.random(in: 0...255) })
        try bytes.write(to: photo, options: .atomic)
      }
    }
    var query: OpaquePointer?
    guard
      sqlite3_prepare_v2(
        db, "SELECT revision,title,body FROM notes ORDER BY revision DESC LIMIT 1", -1, &query, nil)
        == SQLITE_OK
    else { throw CocoaError(.fileReadCorruptFile) }
    defer { sqlite3_finalize(query) }
    guard sqlite3_step(query) == SQLITE_ROW else { throw CocoaError(.fileReadCorruptFile) }
    let bytes = try Data(contentsOf: photo)
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    let version = Int(sqlite3_column_int(query, 0))
    let result = Journal(
      title: String(cString: sqlite3_column_text(query, 1)),
      text: String(cString: sqlite3_column_text(query, 2)), version: version, digest: digest)
    try "\(version) \(digest)\n".write(
      to: files.deletingLastPathComponent().appendingPathComponent("tmp/loaded.txt"),
      atomically: true, encoding: .utf8)
    return result
  }
}

@main
struct Probe: App {
  let journal = try? Journal.load()
  var body: some Scene {
    WindowGroup {
      ZStack {
        Color(red: 0.96, green: 0.95, blue: 0.90).ignoresSafeArea()
        VStack(alignment: .leading, spacing: 22) {
          HStack {
            Image(systemName: "mountain.2.fill").font(.title2)
            Text("FIELD NOTES").tracking(3).font(.caption.bold())
            Spacer()
            Text("IOS  /  TEST").font(.caption.monospaced())
          }
          if let entry = journal {
            Spacer()
            Canvas { context, size in
              for i in 0..<4 {
                let layer = Double(i)
                var path = Path()
                path.move(to: CGPoint(x: 0, y: size.height))
                for x in 0...Int(size.width) {
                  let u = Double(x) / size.width
                  let y =
                    0.20 + layer * 0.175 + 0.10 * sin(6 * u + layer * 3) + 0.04
                    * cos(18 * u + layer) + 0.012 * sin(47 * u)
                  path.addLine(to: CGPoint(x: Double(x), y: size.height * y))
                }
                path.addLine(to: CGPoint(x: size.width, y: size.height))
                context.fill(
                  path,
                  with: .color(
                    Color(
                      red: 0.54 - layer * 0.15, green: 0.70 - layer * 0.13,
                      blue: 0.63 - layer * 0.12)))
              }
            }.frame(height: 200).background(Color(red: 0.90, green: 0.87, blue: 0.78)).clipShape(
              RoundedRectangle(cornerRadius: 12))
            Text("ENTRY  0\(entry.version)   /   SQLITE").font(.caption.monospaced().bold())
            Text(entry.title).font(.system(size: 43, weight: .medium, design: .serif))
            Text(entry.text).font(.title3).lineSpacing(5)
            Spacer()
            Divider()
            Label("Track attached  ·  64 KiB", systemImage: "paperclip").font(.subheadline.bold())
            Text("SHA-256  " + entry.digest.prefix(16)).font(.footnote.monospaced())
          } else {
            Spacer()
            Text("No local journal").font(.largeTitle)
            Spacer()
          }
        }.padding(30).foregroundStyle(Color(red: 0.07, green: 0.22, blue: 0.18))
      }.preferredColorScheme(.light)
    }
  }
}
