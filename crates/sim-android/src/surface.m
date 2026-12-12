#import <Accelerate/Accelerate.h>
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#include <mach/mach.h>
#include <servers/bootstrap.h>

// The screen message received by crates/panel/src/screens.m.
typedef struct {
  mach_msg_header_t header;
  mach_msg_body_t body;
  mach_msg_port_descriptor_t port;
  char device[64];
} ScreenMessage;

mach_port_t android_screen_port(const char *service) {
  mach_port_t port = MACH_PORT_NULL;
  bootstrap_look_up(bootstrap_port, service, &port);
  return port;
}

void android_screen_close(mach_port_t port) {
  mach_port_deallocate(mach_task_self(), port);
}

IOSurfaceRef android_surface_create(uint32_t width, uint32_t height) {
  @autoreleasepool {
    return IOSurfaceCreate((__bridge CFDictionaryRef)@{
      (__bridge NSString *)kIOSurfaceWidth: @(width),
      (__bridge NSString *)kIOSurfaceHeight: @(height),
      (__bridge NSString *)kIOSurfaceBytesPerElement: @4,
      (__bridge NSString *)kIOSurfaceBytesPerRow: @(IOSurfaceAlignProperty(kIOSurfaceBytesPerRow, 4 * (size_t)width)),
      (__bridge NSString *)kIOSurfacePixelFormat: @((uint32_t)'BGRA'),
    });
  }
}

bool android_rgb_to_bgra(const uint8_t *rgb, size_t length, uint8_t *bgra, size_t width, size_t height, size_t stride) {
  if (length != width * height * 3 || stride < width * 4) return false;
  const vImage_Buffer input = {(void *)rgb, height, width, width * 3};
  const vImage_Buffer output = {bgra, height, width, stride};
  return vImageConvert_RGB888toBGRA8888(&input, NULL, 255, &output, false, kvImageNoFlags) == kvImageNoError;
}

bool android_surface_write(IOSurfaceRef surface, const uint8_t *pixels, size_t length) {
  size_t width = IOSurfaceGetWidth(surface), height = IOSurfaceGetHeight(surface);
  size_t stride = IOSurfaceGetBytesPerRow(surface);
  if (length != width * height * 3 || stride < width * 4 || IOSurfaceLock(surface, 0, NULL) != KERN_SUCCESS) return false;
  bool copied = android_rgb_to_bgra(pixels, length, IOSurfaceGetBaseAddress(surface), width, height, stride);
  return IOSurfaceUnlock(surface, 0, NULL) == KERN_SUCCESS && copied;
}

void android_surface_drop(IOSurfaceRef surface) {
  CFRelease(surface);
}

// 1: sent, 0: mailbox busy (retry a new surface), -1: the app's port is gone.
int android_screen_send(mach_port_t port, const char *device, IOSurfaceRef surface) {
  ScreenMessage msg = {
    .header = {
      .msgh_bits = MACH_MSGH_BITS(MACH_MSG_TYPE_COPY_SEND, 0) | MACH_MSGH_BITS_COMPLEX,
      .msgh_size = sizeof(msg),
      .msgh_remote_port = port,
      .msgh_id = surface ? 1 : 2,
    },
    .body = {.msgh_descriptor_count = 1},
    .port = {
      .name = surface ? IOSurfaceCreateMachPort(surface) : MACH_PORT_NULL,
      .disposition = MACH_MSG_TYPE_MOVE_SEND,
      .type = MACH_MSG_PORT_DESCRIPTOR,
    },
  };
  if (surface && msg.port.name == MACH_PORT_NULL) return -1;
  strlcpy(msg.device, device, sizeof(msg.device));
  mach_msg_return_t result = mach_msg(&msg.header, MACH_SEND_MSG | MACH_SEND_TIMEOUT,
                                      sizeof(msg), 0, MACH_PORT_NULL, 0, MACH_PORT_NULL);
  if (result != MACH_MSG_SUCCESS && msg.port.name != MACH_PORT_NULL) android_screen_close(msg.port.name);
  return result == MACH_MSG_SUCCESS ? 1 : result == MACH_SEND_TIMED_OUT ? 0 : -1;
}
