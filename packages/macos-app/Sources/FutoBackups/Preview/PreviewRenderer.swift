import AppKit
import CoreImage
import SwiftUI

@MainActor
enum PreviewRenderer {
  static var outputDirectory: URL? {
    guard let path = ProcessInfo.processInfo.environment["FUTO_BACKUPS_PREVIEW"], !path.isEmpty else { return nil }
    return URL(fileURLWithPath: path, isDirectory: true)
  }

  private static let appearances: [(suffix: String, name: NSAppearance.Name)] = [
    ("light", .aqua), ("dark", .darkAqua),
  ]

  static func render(into directory: URL) -> Never {
    NSApplication.shared.setActivationPolicy(.accessory)
    NSApplication.shared.applicationIconImage = appIcon()
    let suiteName = "org.futo.backups.mac.preview.\(UUID().uuidString)"
    guard let defaults = UserDefaults(suiteName: suiteName) else { fail("Could not create preview defaults") }
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      for scene in PreviewScene.allCases {
        for appearance in appearances {
          let url = directory.appendingPathComponent("\(scene.rawValue)-\(appearance.suffix).png")
          try capture(
            scene.view(defaults: defaults), size: scene.size, windowButtons: scene.showsWindowButtons,
            appearance: appearance.name, to: url)
          print(url.path)
        }
      }
    } catch {
      defaults.removePersistentDomain(forName: suiteName)
      fail("Preview failed: \(error)")
    }
    defaults.removePersistentDomain(forName: suiteName)
    exit(0)
  }

  private static func capture(
    _ view: AnyView, size: CGSize?, windowButtons: Bool, appearance name: NSAppearance.Name, to url: URL
  ) throws {
    let origin = NSPoint(x: -20_000, y: -20_000)
    let hosting = NSHostingView(rootView: view)
    let frameSize = size ?? hosting.fittingSize
    let window = NSWindow(
      contentRect: NSRect(origin: origin, size: frameSize),
      styleMask: windowButtons ? [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView] : .borderless,
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.appearance = NSAppearance(named: name)
    window.backgroundColor = .windowBackgroundColor
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    hosting.sizingOptions = []
    hosting.sceneBridgingOptions = [.toolbars]
    window.contentView = hosting
    window.setFrame(NSRect(origin: origin, size: frameSize), display: false)
    window.orderFrontRegardless()
    settle()
    let bitmap = try snapshot(window, appearance: name)
    if let sheet = window.attachedSheet {
      settle()
      let sheetBitmap = try snapshot(sheet, appearance: name)
      let offset = NSPoint(x: sheet.frame.minX - window.frame.minX, y: sheet.frame.minY - window.frame.minY)
      NSAppearance(named: name)?.performAsCurrentDrawingAppearance {
        draw(sheetBitmap, at: offset, onto: bitmap)
      }
      window.endSheet(sheet)
    }
    guard let png = bitmap.representation(using: .png, properties: [:]) else { throw PreviewError.noBitmap }
    try png.write(to: url)
    window.orderOut(nil)
    window.close()
  }

  private static func snapshot(_ window: NSWindow, appearance name: NSAppearance.Name) throws -> NSBitmapImageRep {
    guard let frame = window.contentView?.superview else { throw PreviewError.noWindowFrame }
    let plain = NSAppearance(named: name)
    for view in descendants(of: frame)
    where view.appearance?.name == .vibrantDark || view.appearance?.name == .vibrantLight {
      view.appearance = plain
    }
    settle()
    frame.layoutSubtreeIfNeeded()
    window.displayIfNeeded()
    settle()
    guard let bitmap = frame.bitmapImageRepForCachingDisplay(in: frame.bounds),
      let appearance = NSAppearance(named: name)
    else { throw PreviewError.noBitmap }
    let vibrant = frame.layer.map(vibrantLayers(in:)) ?? []
    vibrant.forEach { $0.layer.isHidden = true }
    appearance.performAsCurrentDrawingAppearance {
      frame.cacheDisplay(in: frame.bounds, to: bitmap)
      drawGlassPanels(in: frame, onto: bitmap)
      drawRecolored(vibrant, in: frame, onto: bitmap)
    }
    return bitmap
  }

  private static func draw(_ sheet: NSBitmapImageRep, at offset: NSPoint, onto bitmap: NSBitmapImageRep) {
    guard let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    let rect = NSRect(origin: offset, size: sheet.size)
    let panel = NSBezierPath(roundedRect: rect, xRadius: 20, yRadius: 20)
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
    shadow.shadowBlurRadius = 24
    shadow.shadowOffset = NSSize(width: 0, height: -6)
    NSGraphicsContext.saveGraphicsState()
    shadow.set()
    NSColor.windowBackgroundColor.setFill()
    panel.fill()
    NSGraphicsContext.restoreGraphicsState()
    panel.addClip()
    sheet.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    NSGraphicsContext.restoreGraphicsState()
  }

  private static func appIcon() -> NSImage? {
    let renderer = ImageRenderer(content: AppGlyph(size: 104).padding(12))
    renderer.scale = 2
    return renderer.nsImage
  }

  // Liquid Glass panels show their content through portals, and sidebar text through colour-matrix filters, none of
  // which cacheDisplay applies; redraw those parts by hand so the sidebar does not come out blank or unreadable.
  private static func drawGlassPanels(in frame: NSView, onto bitmap: NSBitmapImageRep) {
    let panels = descendants(of: frame).compactMap { $0 as? NSGlassEffectView }.filter { $0.bounds.height > 200 }
    guard !panels.isEmpty, let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    for panel in panels {
      NSColor.underPageBackgroundColor.setFill()
      panel.convert(panel.bounds, to: frame).fill()
      guard let content = panel.contentView else { continue }
      draw(content, in: frame)
      let highlights = descendants(of: content).compactMap { $0 as? NSVisualEffectView }.filter { !$0.isHidden }
      for highlight in highlights {
        highlight.isHidden = true
        NSColor.unemphasizedSelectedContentBackgroundColor.setFill()
        NSBezierPath(roundedRect: highlight.convert(highlight.bounds, to: frame), xRadius: 8, yRadius: 8).fill()
      }
      for row in descendants(of: content).compactMap({ $0 as? NSTableRowView }) {
        draw(row, in: frame)
      }
      highlights.forEach { $0.isHidden = false }
    }
    for titlebar in descendants(of: frame) where String(describing: type(of: titlebar)) == "NSTitlebarContainerView" {
      draw(titlebar, in: frame)
    }
    NSGraphicsContext.restoreGraphicsState()
  }

  private static func drawRecolored(
    _ vibrant: [(layer: CALayer, matrix: [CGFloat])], in frame: NSView, onto bitmap: NSBitmapImageRep
  ) {
    guard let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return }
    for (layer, matrix) in vibrant {
      layer.isHidden = false
      drawRecolored(layer, matrix: matrix, in: frame, context: context.cgContext)
    }
  }

  private static func vibrantLayers(in layer: CALayer) -> [(layer: CALayer, matrix: [CGFloat])] {
    let own = colorMatrix(of: layer).map { [(layer, $0)] } ?? []
    guard !layer.isHidden else { return [] }
    return own + (layer.sublayers ?? []).flatMap(vibrantLayers(in:))
  }

  private static func colorMatrix(of layer: CALayer) -> [CGFloat]? {
    let filters = (layer.filters ?? []) + [layer.compositingFilter].compactMap { $0 }
    for case let filter as NSObject in filters where String(describing: filter).hasPrefix("vibrantColorMatrix") {
      guard let value = filter.value(forKey: "inputColorMatrix") as? NSValue else { continue }
      var matrix = [Float](repeating: 0, count: 20)
      matrix.withUnsafeMutableBytes { value.getValue($0.baseAddress!, size: $0.count) }
      return matrix.map { CGFloat($0) }
    }
    return nil
  }

  private static func drawRecolored(_ layer: CALayer, matrix m: [CGFloat], in frame: NSView, context: CGContext) {
    guard let root = frame.layer, layer.bounds.width > 0, layer.bounds.height > 0,
      let space = CGColorSpace(name: CGColorSpace.sRGB),
      let offscreen = CGContext(
        data: nil, width: Int(layer.bounds.width * 2), height: Int(layer.bounds.height * 2), bitsPerComponent: 8,
        bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return }
    offscreen.scaleBy(x: 2, y: 2)
    if layer.contentsAreFlipped() {
      offscreen.translateBy(x: 0, y: layer.bounds.height)
      offscreen.scaleBy(x: 1, y: -1)
    }
    offscreen.translateBy(x: -layer.bounds.minX, y: -layer.bounds.minY)
    layer.render(in: offscreen)
    guard let image = offscreen.makeImage(), let filter = CIFilter(name: "CIColorMatrix") else { return }
    filter.setValue(CIImage(cgImage: image), forKey: kCIInputImageKey)
    filter.setValue(CIVector(x: m[0], y: m[1], z: m[2], w: m[3]), forKey: "inputRVector")
    filter.setValue(CIVector(x: m[5], y: m[6], z: m[7], w: m[8]), forKey: "inputGVector")
    filter.setValue(CIVector(x: m[10], y: m[11], z: m[12], w: m[13]), forKey: "inputBVector")
    filter.setValue(CIVector(x: m[15], y: m[16], z: m[17], w: m[18]), forKey: "inputAVector")
    filter.setValue(CIVector(x: m[4], y: m[9], z: m[14], w: m[19]), forKey: "inputBiasVector")
    guard let output = filter.outputImage, let recolored = CIContext().createCGImage(output, from: output.extent)
    else { return }
    context.draw(recolored, in: layer.convert(layer.bounds, to: root))
  }

  private static func draw(_ view: NSView, in frame: NSView) {
    guard let rendered = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
    view.cacheDisplay(in: view.bounds, to: rendered)
    rendered.draw(
      in: view.convert(view.bounds, to: frame), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true,
      hints: nil)
  }

  private static func descendants(of view: NSView) -> [NSView] {
    view.subviews + view.subviews.flatMap(descendants(of:))
  }

  private static func settle() {
    for _ in 0..<12 {
      RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    }
  }

  private static func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
  }
}

enum PreviewError: Error {
  case noWindowFrame
  case noBitmap
}
