#import <AVFoundation/AVFoundation.h>
#import <Accelerate/Accelerate.h>

// An MP4 of the emulator's RGB888 frames, encoded by the Mac's hardware H.264 (crates/sim-android/src/capture.rs).
@interface AndroidRecording : NSObject
@property AVAssetWriter *writer;
@property AVAssetWriterInput *input;
@property AVAssetWriterInputPixelBufferAdaptor *adaptor;
@property CVPixelBufferRef held;
@property CMTime last;
@property size_t width, height;
@end

@implementation AndroidRecording
- (void)dealloc {
  if (_held) CVPixelBufferRelease(_held);
}
@end

void *android_rec_open(const char *path, uint32_t width, uint32_t height) {
  if (width == 0 || height == 0) return NULL;
  @autoreleasepool {
    NSURL *url = [NSURL fileURLWithPath:@(path)];
    NSError *error = nil;
    AVAssetWriter *writer = [AVAssetWriter assetWriterWithURL:url fileType:AVFileTypeMPEG4 error:&error];
    if (!writer) return NULL;
    writer.shouldOptimizeForNetworkUse = YES;
    // Small enough to attach to a chat (10 MiB), sharp enough to read text.
    double bits = MIN(MAX((double)width * height, 1.5e6), 3e6);
    NSDictionary *settings = @{
      AVVideoCodecKey: AVVideoCodecTypeH264,
      AVVideoWidthKey: @(width),
      AVVideoHeightKey: @(height),
      AVVideoCompressionPropertiesKey: @{
        AVVideoAverageBitRateKey: @(bits),
        AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        AVVideoMaxKeyFrameIntervalDurationKey: @2,
        AVVideoExpectedSourceFrameRateKey: @60,
        AVVideoAllowFrameReorderingKey: @NO,
      },
    };
    AVAssetWriterInput *input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:settings];
    input.expectsMediaDataInRealTime = YES;
    if (![writer canAddInput:input]) return NULL;
    [writer addInput:input];
    AndroidRecording *rec = [AndroidRecording new];
    rec.adaptor = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input sourcePixelBufferAttributes:@{
      (NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
      (NSString *)kCVPixelBufferWidthKey: @(width),
      (NSString *)kCVPixelBufferHeightKey: @(height),
    }];
    if (![writer startWriting]) return NULL;
    [writer startSessionAtSourceTime:kCMTimeZero];
    rec.writer = writer;
    rec.input = input;
    rec.width = width;
    rec.height = height;
    rec.last = kCMTimeInvalid;
    return (__bridge_retained void *)rec;
  }
}

static bool append(AndroidRecording *rec, CVPixelBufferRef pixels, double seconds) {
  CMTime at = CMTimeMakeWithSeconds(seconds, 600);
  if (CMTIME_IS_VALID(rec.last) && CMTimeCompare(at, rec.last) <= 0) at = CMTimeAdd(rec.last, CMTimeMake(1, 600));
  if (!rec.input.readyForMoreMediaData || ![rec.adaptor appendPixelBuffer:pixels withPresentationTime:at]) return false;
  rec.last = at;
  return true;
}

// Frames of another size (a turn mid-recording) are skipped: the video keeps its first shape.
bool android_rec_frame(void *handle, const uint8_t *rgb, size_t length, uint32_t width, uint32_t height, double seconds) {
  AndroidRecording *rec = (__bridge AndroidRecording *)handle;
  if (width != rec.width || height != rec.height || length != (size_t)width * height * 3) return false;
  CVPixelBufferRef pixels = NULL;
  if (!rec.adaptor.pixelBufferPool || CVPixelBufferPoolCreatePixelBuffer(NULL, rec.adaptor.pixelBufferPool, &pixels) != kCVReturnSuccess) return false;
  CVPixelBufferLockBaseAddress(pixels, 0);
  const vImage_Buffer input = {(void *)rgb, height, width, (size_t)width * 3};
  const vImage_Buffer output = {CVPixelBufferGetBaseAddress(pixels), height, width, CVPixelBufferGetBytesPerRow(pixels)};
  bool copied = vImageConvert_RGB888toBGRA8888(&input, NULL, 255, &output, false, kvImageNoFlags) == kvImageNoError;
  CVPixelBufferUnlockBaseAddress(pixels, 0);
  bool done = copied && append(rec, pixels, seconds);
  if (done) {
    if (rec.held) CVPixelBufferRelease(rec.held);
    rec.held = pixels;
  } else {
    CVPixelBufferRelease(pixels);
  }
  return done;
}

// The last picture is held till `seconds`, so a still end lasts till Stop.
bool android_rec_close(void *handle, double seconds) {
  AndroidRecording *rec = (__bridge_transfer AndroidRecording *)handle;
  if (rec.held && CMTIME_IS_VALID(rec.last)) append(rec, rec.held, seconds);
  [rec.input markAsFinished];
  [rec.writer endSessionAtSourceTime:CMTIME_IS_VALID(rec.last) ? rec.last : kCMTimeZero];
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  [rec.writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
  dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  return rec.writer.status == AVAssetWriterStatusCompleted;
}
