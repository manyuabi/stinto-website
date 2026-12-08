// Convert an animated GIF to an H.264 MP4 (and a PNG of the first frame for the poster), using macOS frameworks only.
// Usage: swift tools/gif2mp4.swift in.gif out.mp4 poster.png
import AVFoundation
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 4 else { print("usage: gif2mp4 in.gif out.mp4 poster.png"); exit(2) }
let inURL = URL(fileURLWithPath: args[1]), outURL = URL(fileURLWithPath: args[2]), posterURL = URL(fileURLWithPath: args[3])

guard let src = CGImageSourceCreateWithURL(inURL as CFURL, nil) else { print("cannot read gif"); exit(1) }
let count = CGImageSourceGetCount(src)
guard count > 0, let first = CGImageSourceCreateImageAtIndex(src, 0, nil) else { print("no frames"); exit(1) }

// H.264 needs even dimensions.
let width = first.width & ~1, height = first.height & ~1

func delay(_ i: Int) -> Double {
  let props = CGImageSourceCopyPropertiesAtIndex(src, i, nil) as? [CFString: Any]
  let gif = props?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
  let d = (gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double) ?? (gif?[kCGImagePropertyGIFDelayTime] as? Double) ?? 0.1
  return d < 0.02 ? 0.1 : d  // browsers treat tiny delays as 100 ms
}

// Poster: first frame as PNG.
if let dest = CGImageDestinationCreateWithURL(posterURL as CFURL, UTType.png.identifier as CFString, 1, nil) {
  CGImageDestinationAddImage(dest, first, nil); CGImageDestinationFinalize(dest)
}

// Bitrate: about 1.2 bits per pixel per second, but never more than half the GIF's own size.
let duration = (0..<count).reduce(0.0) { $0 + delay($1) }
let gifBits = Double(((try? FileManager.default.attributesOfItem(atPath: inURL.path)[.size]) as? Int) ?? 0) * 8
let bitrate = Int(max(150_000, min(Double(width * height) * 1.2, gifBits * 0.5 / max(duration, 0.5))))

try? FileManager.default.removeItem(at: outURL)
let writer = try! AVAssetWriter(outputURL: outURL, fileType: .mp4)
let settings: [String: Any] = [
  AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
  AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: bitrate, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel],
]
let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
])
writer.add(input)
writer.startWriting()
writer.startSession(atSourceTime: .zero)

let space = CGColorSpaceCreateDeviceRGB()
var t = 0.0
for i in 0..<count {
  guard let frame = CGImageSourceCreateImageAtIndex(src, i, nil) else { continue }
  var pb: CVPixelBuffer?
  CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
  guard let buf = pb else { continue }
  CVPixelBufferLockBaseAddress(buf, [])
  let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buf), width: width, height: height, bitsPerComponent: 8,
                      bytesPerRow: CVPixelBufferGetBytesPerRow(buf), space: space, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
  ctx.draw(frame, in: CGRect(x: 0, y: height - frame.height, width: frame.width, height: frame.height))
  CVPixelBufferUnlockBaseAddress(buf, [])
  while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.005) }
  adaptor.append(buf, withPresentationTime: CMTime(seconds: t, preferredTimescale: 600))
  t += delay(i)
}
input.markAsFinished()
writer.endSession(atSourceTime: CMTime(seconds: t, preferredTimescale: 600))
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
if writer.status != .completed { print("failed: \(String(describing: writer.error))"); exit(1) }
print("\(count) frames, \(String(format: "%.1f", t)) s, \(width)x\(height)")
