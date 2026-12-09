// Renders the tray app's images from the Noemata logo SVGs:
//   swift render_icons.swift <menu-bar.svg> <app-icon.svg> <resources-dir> <iconset-dir>
// Writes `MenuBarIcon.pdf` (a vector template image for the menu bar) to the resources
// directory and the PNG sizes of an `.iconset` to the iconset directory.
import AppKit

let arguments = CommandLine.arguments
guard arguments.count == 5 else {
  FileHandle.standardError.write(
    "usage: render_icons.swift <menu-bar.svg> <app-icon.svg> <resources-dir> <iconset-dir>\n"
      .data(using: .utf8)!)
  exit(2)
}

func loadImage(_ path: String) -> NSImage {
  guard let image = NSImage(contentsOfFile: path) else {
    FileHandle.standardError.write("Cannot read \(path)\n".data(using: .utf8)!)
    exit(1)
  }
  return image
}

let menuBarMark = loadImage(arguments[1])
let appMark = loadImage(arguments[2])
let resourcesDir = URL(fileURLWithPath: arguments[3])
let iconsetDir = URL(fileURLWithPath: arguments[4])

/// The menu bar image: the mark at 18 × 18 pt, matching the height of system status items.
func writeMenuBarPDF(to url: URL) {
  var box = CGRect(x: 0, y: 0, width: 18, height: 18)
  guard let context = CGContext(url as CFURL, mediaBox: &box, nil) else {
    exit(1)
  }
  context.beginPDFPage(nil)
  NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
  let inset: CGFloat = 1
  menuBarMark.draw(in: box.insetBy(dx: inset, dy: inset))
  NSGraphicsContext.current = nil
  context.endPDFPage()
  context.closePDF()
}

/// One app icon size: the mark on a white rounded square, following the macOS icon grid
/// (an 824 pt body with a 185 pt corner radius on a 1024 pt canvas).
func appIconPNG(pixels: Int) -> Data {
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0)!
  let scale = CGFloat(pixels) / 1024
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  let body = CGRect(x: 100, y: 100, width: 824, height: 824).applying(
    CGAffineTransform(scaleX: scale, y: scale))
  NSColor.white.setFill()
  NSBezierPath(roundedRect: body, xRadius: 185 * scale, yRadius: 185 * scale).fill()
  appMark.draw(in: body.insetBy(dx: body.width * 0.2, dy: body.height * 0.2))
  NSGraphicsContext.restoreGraphicsState()
  return rep.representation(using: .png, properties: [:])!
}

try FileManager.default.createDirectory(at: resourcesDir, withIntermediateDirectories: true)
try FileManager.default.createDirectory(at: iconsetDir, withIntermediateDirectories: true)
writeMenuBarPDF(to: resourcesDir.appendingPathComponent("MenuBarIcon.pdf"))
for points in [16, 32, 128, 256, 512] {
  try appIconPNG(pixels: points).write(to: iconsetDir.appendingPathComponent("icon_\(points)x\(points).png"))
  try appIconPNG(pixels: points * 2).write(
    to: iconsetDir.appendingPathComponent("icon_\(points)x\(points)@2x.png"))
}
