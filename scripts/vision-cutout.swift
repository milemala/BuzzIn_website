import AppKit
import CoreImage
import Foundation
import Vision

guard CommandLine.arguments.count >= 3 else {
  fputs("usage: vision-cutout <in.png> <out.png>\n", stderr)
  exit(2)
}

let inURL = URL(fileURLWithPath: CommandLine.arguments[1])
let outURL = URL(fileURLWithPath: CommandLine.arguments[2])

guard let nsImage = NSImage(contentsOf: inURL),
      let tiff = nsImage.tiffRepresentation,
      let bitmap = NSBitmapImageRep(data: tiff),
      let cgImage = bitmap.cgImage else {
  fputs("failed to load \(inURL.path)\n", stderr)
  exit(1)
}

let request = VNGenerateForegroundInstanceMaskRequest()
let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
  try handler.perform([request])
} catch {
  fputs("vision failed: \(error)\n", stderr)
  exit(1)
}

guard let obs = request.results?.first else {
  fputs("no foreground mask\n", stderr)
  exit(1)
}

let maskBuffer: CVPixelBuffer
do {
  maskBuffer = try obs.generateScaledMaskForImage(forInstances: obs.allInstances, from: handler)
} catch {
  fputs("mask failed: \(error)\n", stderr)
  exit(1)
}

let ciSrc = CIImage(cgImage: cgImage)
let ciMask = CIImage(cvPixelBuffer: maskBuffer)
let filter = CIFilter(name: "CIBlendWithMask")!
filter.setValue(ciSrc, forKey: kCIInputImageKey)
filter.setValue(CIImage.empty(), forKey: kCIInputBackgroundImageKey)
filter.setValue(ciMask, forKey: kCIInputMaskImageKey)
guard let out = filter.outputImage else {
  fputs("blend failed\n", stderr)
  exit(1)
}

let ctx = CIContext(options: [.useSoftwareRenderer: false])
let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
try ctx.writePNGRepresentation(of: out, to: outURL, format: .RGBA8, colorSpace: colorSpace)
print("wrote \(outURL.path)")
