import Foundation

let fixtures = URL(fileURLWithPath: CommandLine.arguments[1])

// JSONSerialization drops a byte order mark at the start of a string.
struct Row: Decodable {
  let first: String
  let text: String?
  let number: Int?

  init(from decoder: any Decoder) throws {
    var columns = try decoder.unkeyedContainer()
    first = try columns.decode(String.self)
    text = try? columns.decode(String.self)
    number = try? columns.decode(Int.self)
  }
}

func rows(_ name: String) throws -> [Row] {
  try JSONDecoder().decode([Row].self, from: Data(contentsOf: fixtures.appendingPathComponent(name)))
}

func connections(_ expression: String, _ processorCount: Int) -> Int {
  max(1, Int(expression.trimmingCharacters(in: .whitespaces)) ?? processorCount)
}

let paths = try rows("exclude.json").map(\.first)
let context = ResticContext(
  repository: "r", password: "p", cacheDirectory: URL(fileURLWithPath: "/cache"), home: "/h", connections: 4,
  packSizeMiB: 16, readConcurrency: 2)
let output: [String: Any] = [
  "connections": try rows("connections-math.json").map { connections($0.first, $0.number!) },
  "patterns": paths.map { Exclusions.pattern(forPath: $0) },
  "literalPatterns": paths.map { ResticCommand.childPattern($0) },
  "passwords": try rows("passwords.json").map { row -> Any in
    (try? RepositoryKeys.password(masterKey: row.first, repositoryId: row.text!)) ?? NSNull()
  },
  "commands": [
    ResticCommand.version(home: "/h").arguments,
    ResticCommand.catConfig(context).arguments,
    ResticCommand.backup(context, paths: ["/a", "-b"], excludes: ["*.tmp"], host: "h", tags: ["a", "b"]).arguments,
    ResticCommand.keyRemove(context, id: "abc").arguments,
  ],
]
let data = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys, .withoutEscapingSlashes])
try (data + Data("\n".utf8)).write(to: fixtures.appendingPathComponent("swift.json"))
