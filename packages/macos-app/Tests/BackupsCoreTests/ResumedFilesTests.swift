import Foundation
import Testing

@testable import BackupsCore

private let english = Locale(identifier: "en_US")

private func text(_ resumed: ResumedFiles?) -> String? {
  resumed?.text(locale: english) { "\($0) B" }
}

@Test func aSingleResumedFileIsNotPluralised() {
  #expect(text(ResumedFiles(count: 1, bytes: 5)) == "1 file (5 B) resumed from the interrupted backup")
}

@Test func manyResumedFilesAreCountedWithTheLocaleSeparators() {
  #expect(text(ResumedFiles(count: 1234, bytes: 5600)) == "1,234 files (5600 B) resumed from the interrupted backup")
}

@Test(arguments: [nil, 0] as [Int?])
func nothingResumedHasNoResumedFiles(count: Int?) {
  #expect(ResumedFiles(count: count, bytes: 300) == nil)
}

@Test func progressAndSummaryShowResumedFilesOnlyOnceAFileIsResumed() {
  #expect(BackupProgress(bytesDone: 500).resumed == nil)
  #expect(BackupSummary(filesNew: 3).resumed == nil)
  #expect(BackupProgress(filesResumed: 3, bytesResumed: 300).resumed == ResumedFiles(count: 3, bytes: 300))
  #expect(BackupSummary(filesResumed: 3, bytesResumed: 300).resumed == ResumedFiles(count: 3, bytes: 300))
}

@Test func resumedFilesBelongOnlyToTheSnapshotTheRunCreated() {
  let record = RunRecord(
    startedAt: Date(timeIntervalSince1970: 0), finishedAt: Date(timeIntervalSince1970: 5), status: .complete,
    snapshotId: "abc", filesResumed: 3, bytesResumed: 300)

  #expect(record.resumed(forSnapshot: "abc") == ResumedFiles(count: 3, bytes: 300))
  #expect(record.resumed(forSnapshot: "def") == nil)
}
