// Local macOS scroll-wheel monitor (NSEventMaskScrollWheel): forwards every trackpad and mouse scroll event's
// phase, momentumPhase, scrollingDeltaX/Y, hasPreciseScrollingDeltas, timestamp, contentView coordinates and
// windowNumber straight to Electron's main process with no polling.
#import <AppKit/AppKit.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_threadsafe_function_call_js)(napi_env, napi_value, void *, void *);

extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern int napi_create_uint32(napi_env, uint32_t, napi_value *);
extern int napi_create_double(napi_env, double, napi_value *);
extern int napi_get_boolean(napi_env, bool, napi_value *);
extern int napi_get_undefined(napi_env, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern int napi_call_function(napi_env, napi_value, napi_value, size_t, const napi_value *, napi_value *);
extern int napi_create_threadsafe_function(napi_env, napi_value, napi_value, napi_value, size_t, size_t, void *, void *, void *,
                                           napi_threadsafe_function_call_js, napi_threadsafe_function *);
extern int napi_call_threadsafe_function(napi_threadsafe_function, void *, int);
extern int napi_unref_threadsafe_function(napi_env, napi_threadsafe_function);

#define AUTO_LENGTH SIZE_MAX

typedef struct {
  uint32_t phase;
  uint32_t momentum;
  double dx;
  double dy;
  bool precise;
  double timestamp;
  double x;
  double y;
  double window_number;
} ScrollSample;

static bool last_precise = true;
static uint32_t lift_count = 0;
static id scroll_monitor = nil;
static napi_threadsafe_function wheel_cb = NULL;

static void deliver_wheel(napi_env env, napi_value callback, __unused void *context, void *data) {
  ScrollSample *sample = (ScrollSample *)data;
  if (!sample) return;
  if (env && callback) {
    napi_value args[9], undefined;
    napi_create_uint32(env, sample->phase, &args[0]);
    napi_create_uint32(env, sample->momentum, &args[1]);
    napi_create_double(env, sample->dx, &args[2]);
    napi_create_double(env, sample->dy, &args[3]);
    napi_get_boolean(env, sample->precise, &args[4]);
    napi_create_double(env, sample->timestamp, &args[5]);
    napi_create_double(env, sample->x, &args[6]);
    napi_create_double(env, sample->y, &args[7]);
    napi_create_double(env, sample->window_number, &args[8]);
    napi_get_undefined(env, &undefined);
    napi_call_function(env, undefined, callback, 9, args, NULL);
  }
  free(sample);
}

static void install_monitor(void) {
  if (scroll_monitor) return;
  scroll_monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel
                                                         handler:^NSEvent *(NSEvent *event) {
    bool precise = event.hasPreciseScrollingDeltas ? true : false;
    last_precise = precise;
    NSUInteger phase = (NSUInteger)event.phase;
    NSUInteger momentum = (NSUInteger)event.momentumPhase;
    // NSEventPhaseEnded (8) or Cancelled (16) with no momentum phase: fingers lifted.
    if ((phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) != 0 && momentum == NSEventPhaseNone) {
      lift_count++;
    }
    if (wheel_cb) {
      NSWindow *win = event.window;
      NSView *content = win.contentView;
      NSPoint pt = content ? [content convertPoint:event.locationInWindow fromView:nil] : NSZeroPoint;
      if (content && !content.isFlipped) pt.y = content.bounds.size.height - pt.y;
      ScrollSample *sample = (ScrollSample *)malloc(sizeof(ScrollSample));
      if (sample) {
        sample->phase = (uint32_t)phase;
        sample->momentum = (uint32_t)momentum;
        sample->dx = (double)event.scrollingDeltaX;
        sample->dy = (double)event.scrollingDeltaY;
        sample->precise = precise;
        sample->timestamp = (double)event.timestamp * 1000.0;
        sample->x = (double)pt.x;
        sample->y = (double)pt.y;
        sample->window_number = (double)event.windowNumber;
        if (napi_call_threadsafe_function(wheel_cb, sample, 0) != 0) free(sample);
      }
    }
    return event;
  }];
}

/// `trackpadScroll()`: whether the last scroll-wheel event was a trackpad's; true before any.
static napi_value trackpad_scroll(napi_env env, __unused napi_callback_info info) {
  napi_value value;
  napi_get_boolean(env, last_precise, &value);
  return value;
}

/// `scrollLifts()`: how many times fingers have left the trackpad this run; a change is a lift.
static napi_value scroll_lifts(napi_env env, __unused napi_callback_info info) {
  napi_value value;
  napi_create_uint32(env, lift_count, &value);
  return value;
}

/// `onScrollWheel(callback)`: delivers every native NSEventMaskScrollWheel sample directly to JS.
static napi_value on_scroll_wheel(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], name, undefined;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_get_undefined(env, &undefined);
  if (argc < 1 || wheel_cb) return undefined;
  napi_create_string_utf8(env, "onScrollWheel", AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, deliver_wheel, &wheel_cb) == 0) {
    napi_unref_threadsafe_function(env, wheel_cb);
  }
  return undefined;
}

/// `windowNumber(nativeHandle)`: returns NSWindow.windowNumber for an Electron BrowserWindow's native handle.
static napi_value window_number(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], result;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  void *data = NULL;
  size_t length = 0;
  double num = 0;
  if (argc == 1 && napi_get_buffer_info(env, argv[0], &data, &length) == 0 && length >= sizeof(void *)) {
    NSView *content = (__bridge NSView *)(*(void **)data);
    if (content.window) num = (double)content.window.windowNumber;
  }
  napi_create_double(env, num, &result);
  return result;
}

void brigadier_scroll(napi_env env, napi_value exports) {
  install_monitor();
  struct {
    const char *name;
    napi_callback call;
  } calls[] = {
      {"trackpadScroll", trackpad_scroll},
      {"scrollLifts", scroll_lifts},
      {"onScrollWheel", on_scroll_wheel},
      {"windowNumber", window_number},
  };
  for (size_t i = 0; i < sizeof calls / sizeof *calls; i++) {
    napi_value function;
    if (napi_create_function(env, calls[i].name, AUTO_LENGTH, calls[i].call, NULL, &function) == 0) {
      napi_set_named_property(env, exports, calls[i].name, function);
    }
  }
}
