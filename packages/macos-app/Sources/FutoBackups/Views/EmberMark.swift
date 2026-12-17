import SwiftUI

enum EmberMark {
  static let mountains: Path = {
    var path = Path()
    path.move(to: CGPoint(x: 312, y: 389))
    path.addLine(to: CGPoint(x: 381, y: 288))
    path.addQuadCurve(to: CGPoint(x: 459, y: 288), control: CGPoint(x: 420, y: 232))
    path.addLine(to: CGPoint(x: 528, y: 389))
    path.addQuadCurve(to: CGPoint(x: 510, y: 422), control: CGPoint(x: 550, y: 422))
    path.addLine(to: CGPoint(x: 466, y: 422))
    path.addQuadCurve(to: CGPoint(x: 459, y: 429), control: CGPoint(x: 459, y: 422))
    path.addLine(to: CGPoint(x: 459, y: 539))
    path.addQuadCurve(to: CGPoint(x: 429, y: 569), control: CGPoint(x: 459, y: 569))
    path.addLine(to: CGPoint(x: 411, y: 569))
    path.addQuadCurve(to: CGPoint(x: 381, y: 539), control: CGPoint(x: 381, y: 569))
    path.addLine(to: CGPoint(x: 381, y: 429))
    path.addQuadCurve(to: CGPoint(x: 374, y: 422), control: CGPoint(x: 381, y: 422))
    path.addLine(to: CGPoint(x: 330, y: 422))
    path.addQuadCurve(to: CGPoint(x: 312, y: 389), control: CGPoint(x: 290, y: 422))
    path.closeSubpath()
    path.move(to: CGPoint(x: 167, y: 638))
    path.addLine(to: CGPoint(x: 268, y: 479))
    path.addQuadCurve(to: CGPoint(x: 306, y: 460), control: CGPoint(x: 280, y: 460))
    path.addLine(to: CGPoint(x: 331, y: 460))
    path.addQuadCurve(to: CGPoint(x: 341, y: 470), control: CGPoint(x: 341, y: 460))
    path.addLine(to: CGPoint(x: 341, y: 540))
    path.addQuadCurve(to: CGPoint(x: 410, y: 609), control: CGPoint(x: 341, y: 609))
    path.addLine(to: CGPoint(x: 430, y: 609))
    path.addQuadCurve(to: CGPoint(x: 499, y: 540), control: CGPoint(x: 499, y: 609))
    path.addLine(to: CGPoint(x: 499, y: 470))
    path.addQuadCurve(to: CGPoint(x: 509, y: 460), control: CGPoint(x: 499, y: 460))
    path.addLine(to: CGPoint(x: 534, y: 460))
    path.addQuadCurve(to: CGPoint(x: 572, y: 479), control: CGPoint(x: 560, y: 460))
    path.addLine(to: CGPoint(x: 673, y: 638))
    path.addQuadCurve(to: CGPoint(x: 630, y: 716), control: CGPoint(x: 718, y: 716))
    path.addLine(to: CGPoint(x: 210, y: 716))
    path.addQuadCurve(to: CGPoint(x: 167, y: 638), control: CGPoint(x: 122, y: 716))
    path.closeSubpath()
    path.move(to: CGPoint(x: 613, y: 470))
    path.addLine(to: CGPoint(x: 646, y: 420))
    path.addQuadCurve(to: CGPoint(x: 722, y: 426), control: CGPoint(x: 684, y: 363))
    path.addLine(to: CGPoint(x: 851, y: 638))
    path.addQuadCurve(to: CGPoint(x: 808, y: 716), control: CGPoint(x: 896, y: 716))
    path.addLine(to: CGPoint(x: 730, y: 716))
    path.addQuadCurve(to: CGPoint(x: 717, y: 697), control: CGPoint(x: 713, y: 716))
    path.addQuadCurve(to: CGPoint(x: 699, y: 613), control: CGPoint(x: 724, y: 666))
    path.closeSubpath()
    return path
  }()

  static let cloud: Path = {
    var path = Path()
    path.move(to: CGPoint(x: 569.93, y: 358))
    path.addCurve(
      to: CGPoint(x: 566.93, y: 283), control1: CGPoint(x: 517.93, y: 358), control2: CGPoint(x: 514.93, y: 287))
    path.addCurve(
      to: CGPoint(x: 707.93, y: 281), control1: CGPoint(x: 582.93, y: 207), control2: CGPoint(x: 689.93, y: 207))
    path.addCurve(
      to: CGPoint(x: 726.93, y: 358), control1: CGPoint(x: 773.93, y: 273), control2: CGPoint(x: 782.93, y: 358))
    path.closeSubpath()
    return path
  }()

  static let whole: Path = {
    var path = mountains
    path.addPath(cloud)
    return path
  }()

  static func tileTransform(side: CGFloat) -> CGAffineTransform {
    CGAffineTransform(scaleX: side / 1000, y: side / 1000)
      .translatedBy(x: 500, y: 510)
      .scaledBy(x: 1.06, y: 1.06)
      .translatedBy(x: -510, y: -490)
  }
}
