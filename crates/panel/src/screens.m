// Device screens drawn natively (simulator.md "The tab"): the simulator helpers hand this process each device's
// IOSurface over a Mach port this addon checks in, and each view of the device shows it in a CALayer under the page,
// which is clear over the screen's rect. Only "the surface changed" crosses processes per frame; no pixel is copied,
// encoded or decoded. Every call comes on the main thread, as Node's do and the port's dispatch source is.
#import <AppKit/AppKit.h>
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#include <bsm/libbsm.h>
#include <mach/mach.h>
#include <servers/bootstrap.h>
#include <unistd.h>

// Node's own, found in the app's process when it loads the addon (build.rs).
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_threadsafe_function_call_js)(napi_env, napi_value, void *, void *);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
extern int napi_get_value_double(napi_env, napi_value, double *);
extern int napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern int napi_create_double(napi_env, double, napi_value *);
extern int napi_get_null(napi_env, napi_value *);
extern int napi_get_undefined(napi_env, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern int napi_call_function(napi_env, napi_value, napi_value, size_t, const napi_value *, napi_value *);
extern int napi_create_threadsafe_function(napi_env, napi_value, napi_value, napi_value, size_t, size_t, void *, void *, void *,
                                           napi_threadsafe_function_call_js, napi_threadsafe_function *);
extern int napi_call_threadsafe_function(napi_threadsafe_function, void *, int);
extern int napi_unref_threadsafe_function(napi_env, napi_threadsafe_function);

// The one message the helpers send, its layout theirs too (screen.swift `Share`, sim-android's surface.rs): id 1 hands
// over a device's surface in the port descriptor, id 2 says its pixels changed (no port).
#define AUTO_LENGTH SIZE_MAX
enum { SURFACE = 1, FRAME = 2 };
typedef struct {
  mach_msg_header_t header;
  mach_msg_body_t body;
  mach_msg_port_descriptor_t port;
  char device[64];
} Sent;
typedef struct {
  Sent sent;
  mach_msg_audit_trailer_t trailer;
} Received;

/// Takes no clicks: the page over it does, as it would with no view under it.
@interface BrigadierScreens : NSView
@end
@implementation BrigadierScreens
- (NSView *)hitTest:(NSPoint)point {
  return nil;
}
- (BOOL)isFlipped {
  return YES;
}
@end

/// A view's layers: `clip` is its part not scrolled or cut away, `screen` the whole screen inside it.
@interface BrigadierScreen : NSObject
@property(nonatomic, copy) NSString *device;
@property(nonatomic, strong) CALayer *clip;
@property(nonatomic, strong) CALayer *screen;
@end
@implementation BrigadierScreen
@end

static mach_port_t port = MACH_PORT_NULL;
static dispatch_source_t source;
static char service[96];
static NSMutableDictionary<NSString *, id> *surfaces;            // device → its IOSurface
static NSMutableDictionary<NSString *, BrigadierScreen *> *views;  // a page's view id → its layers
static napi_threadsafe_function told;                                // `screensReady`'s callback, if any
static double drawn;                                                 // frames shown, for `screensDrawn`

static void ready(napi_env env, napi_value callback, __unused void *context, void *data) {
  NSArray *said = (__bridge_transfer NSArray *)data;
  if (!env || !callback) return;
  napi_value args[3], undefined;
  napi_create_string_utf8(env, [said[0] UTF8String], AUTO_LENGTH, &args[0]);
  napi_create_double(env, [said[1] doubleValue], &args[1]);
  napi_create_double(env, [said[2] doubleValue], &args[2]);
  napi_get_undefined(env, &undefined);
  napi_call_function(env, undefined, callback, 3, args, NULL);
}

/// The layers of `device` show `surface`'s pixels again; `whole` gives them the surface itself first.
static void show(NSString *device, BOOL whole) {
  id surface = surfaces[device];
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  for (BrigadierScreen *view in views.allValues) {
    if (![view.device isEqualToString:device]) continue;
    if (whole || view.screen.contents != surface) view.screen.contents = surface;
    // The same surface drawn again in place: CoreAnimation caches its contents until told, as Chromium tells it.
    else if ([view.screen respondsToSelector:@selector(setContentsChanged)]) [view.screen performSelector:@selector(setContentsChanged)];
    else view.screen.contents = nil, view.screen.contents = surface;
  }
  [CATransaction commit];
  drawn++;
}

static void receive(void) {
  NSMutableDictionary<NSString *, NSNumber *> *pending = nil;
  for (;;) {
    Received in;
    mach_msg_return_t got =
        mach_msg(&in.sent.header, MACH_RCV_MSG | MACH_RCV_TIMEOUT | MACH_RCV_TRAILER_TYPE(MACH_MSG_TRAILER_FORMAT_0) |
                                      MACH_RCV_TRAILER_ELEMENTS(MACH_RCV_TRAILER_AUDIT),
                 0, sizeof in, port, 0, MACH_PORT_NULL);
    if (got == MACH_RCV_TOO_LARGE) continue;
    if (got != MACH_MSG_SUCCESS) break;
    BOOL complex = (in.sent.header.msgh_bits & MACH_MSGH_BITS_COMPLEX) != 0;
    // Only this user's processes: a surface from anyone else is dropped.
    BOOL ours = in.sent.header.msgh_size == sizeof(Sent) && audit_token_to_euid(in.trailer.msgh_audit) == geteuid();
    mach_port_t carried = ours && complex && in.sent.body.msgh_descriptor_count == 1 &&
        in.sent.port.type == MACH_MSG_PORT_DESCRIPTOR ? in.sent.port.name : MACH_PORT_NULL;
    in.sent.device[sizeof in.sent.device - 1] = 0;
    NSString *device = ours ? @(in.sent.device) : nil;
    if (device && in.sent.header.msgh_id == SURFACE && carried != MACH_PORT_NULL) {
      IOSurfaceRef surface = IOSurfaceLookupFromMachPort(carried);
      if (surface) {
        surfaces[device] = (__bridge_transfer id)surface;
        if (!pending) pending = [NSMutableDictionary dictionary];
        pending[device] = @YES;
        if (told) {
          NSArray *said = @[ device, @(IOSurfaceGetWidth(surface)), @(IOSurfaceGetHeight(surface)) ];
          napi_call_threadsafe_function(told, (__bridge_retained void *)said, 0);
        }
      }
    } else if (device && in.sent.header.msgh_id == FRAME && surfaces[device]) {
      if (!pending) pending = [NSMutableDictionary dictionary];
      if (!pending[device]) pending[device] = @NO;
    }
    mach_msg_destroy(&in.sent.header);
  }
  for (NSString *device in pending) {
    show(device, [pending[device] boolValue]);
  }
}

/// `screensService()`: the Mach name the helpers send surfaces to, checked in at the first call; null where it can't be.
static napi_value screens_service(napi_env env, __unused napi_callback_info info) {
  napi_value value;
  if (port == MACH_PORT_NULL) {
    snprintf(service, sizeof service, "sh.brigadier.screens.%d", getpid());
    if (bootstrap_check_in(bootstrap_port, service, &port) != KERN_SUCCESS) {
      port = MACH_PORT_NULL;
      service[0] = 0;
    } else {
      // A burst of frames while the main thread is busy queues rather than blocks a helper (it never waits anyway).
      mach_port_limits_t limits = {.mpl_qlimit = MACH_PORT_QLIMIT_LARGE};
      mach_port_set_attributes(mach_task_self(), port, MACH_PORT_LIMITS_INFO, (mach_port_info_t)&limits, MACH_PORT_LIMITS_INFO_COUNT);
      surfaces = [NSMutableDictionary dictionary];
      views = [NSMutableDictionary dictionary];
      source = dispatch_source_create(DISPATCH_SOURCE_TYPE_MACH_RECV, port, 0, dispatch_get_main_queue());
      dispatch_source_set_event_handler(source, ^{
        receive();
      });
      dispatch_resume(source);
    }
  }
  if (service[0]) napi_create_string_utf8(env, service, AUTO_LENGTH, &value);
  else napi_get_null(env, &value);
  return value;
}

/// `screensReady(callback)`: `callback(device, width, height)` at each surface a device hands over.
static napi_value screens_ready(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], name, undefined;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_get_undefined(env, &undefined);
  if (argc < 1 || told) return undefined;
  napi_create_string_utf8(env, "screensReady", AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, ready, &told) == 0)
    napi_unref_threadsafe_function(env, told);
  return undefined;
}

/// The page's web view in `window`: the first in its content view, under any web view a browser tab adds.
static NSView *web(NSView *in) {
  if ([NSStringFromClass([in class]) isEqualToString:@"RenderWidgetHostViewCocoa"]) return in;
  for (NSView *each in in.subviews) {
    NSView *found = web(each);
    if (found) return found;
  }
  return nil;
}

/// The window's screens view, made at the bottom of its content view: under the compositor's view, which draws the
/// page (and is clear where the page is), so the page's overlays stay over it.
static BrigadierScreens *host(NSWindow *window) {
  NSView *root = window.contentView;
  for (NSView *each in root.subviews)
    if ([each isKindOfClass:[BrigadierScreens class]]) return (BrigadierScreens *)each;
  BrigadierScreens *made = [[BrigadierScreens alloc] initWithFrame:root.bounds];
  made.wantsLayer = YES;
  made.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [root addSubview:made positioned:NSWindowBelow relativeTo:root.subviews.firstObject];
  return made;
}

static double number(napi_env env, napi_value value) {
  double n = 0;
  napi_get_value_double(env, value, &n);
  return n;
}

static NSString *text(napi_env env, napi_value value) {
  char buffer[256];
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, buffer, sizeof buffer, &length) != 0) return nil;
  return [[NSString alloc] initWithBytes:buffer length:length encoding:NSUTF8StringEncoding];
}

/// `screenShow(window, id, device, x, y, w, h, clipX, clipY, clipW, clipH, radius, turn, red, green, blue, alpha,
/// baseRed, baseGreen, baseBlue, baseAlpha, order)`: view `id` shows `device`'s screen at the rect, in points from the page's top left, cut to the
/// clip rect, its corners rounded by `radius`, turned `turn` quarter turns left, with the page's colour behind its
/// rounded corners (none where the page is clear); the window shows the base colour wherever else the page is cleared (none on a clear page, a bare
/// phone). True once shown.
static napi_value screen_show(napi_env env, napi_callback_info info) {
  size_t argc = 22;
  napi_value argv[22], result;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  void *data = NULL;
  size_t length = 0;
  NSString *key = argc == 22 ? text(env, argv[1]) : nil, *device = key ? text(env, argv[2]) : nil;
  if (!device || napi_get_buffer_info(env, argv[0], &data, &length) != 0 || length < sizeof(void *) || !views) {
    napi_get_null(env, &result);
    return result;
  }
  double n[19];
  for (int i = 0; i < 19; i++) n[i] = number(env, argv[i + 3]);
  NSView *content = (__bridge NSView *)(*(void **)data);
  NSView *page = web(content.window.contentView);
  if (!page) {
    napi_get_null(env, &result);
    return result;
  }
  BrigadierScreens *under = host(content.window);
  NSPoint origin = [page convertPoint:NSZeroPoint toView:under];
  if (!page.isFlipped) origin.y -= page.bounds.size.height;
  BrigadierScreen *view = views[key];
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  CGColorRef base = CGColorCreateSRGB(n[14] / 255, n[15] / 255, n[16] / 255, n[17] / 255);
  under.layer.backgroundColor = base;
  CGColorRelease(base);
  if (!view || view.clip.superlayer != under.layer) {
    [view.clip removeFromSuperlayer];
    view = [BrigadierScreen new];
    view.clip = [CALayer layer];
    view.clip.masksToBounds = YES;
    view.screen = [CALayer layer];
    view.screen.masksToBounds = YES;
    view.screen.contentsGravity = kCAGravityResize;
    [view.clip addSublayer:view.screen];
    [under.layer addSublayer:view.clip];
    views[key] = view;
  }
  view.device = device;
  view.clip.zPosition = n[18];
  view.clip.frame = CGRectMake(origin.x + n[4], origin.y + n[5], n[6], n[7]);
  CGColorRef behind = CGColorCreateSRGB(n[10] / 255, n[11] / 255, n[12] / 255, n[13] / 255);
  view.clip.backgroundColor = behind;
  CGColorRelease(behind);
  // Turned, the surface (the screen upright) is drawn into the rect a quarter turn at a time, as the page's <video> was.
  int turn = ((int)n[9] % 4 + 4) % 4;
  BOOL side = turn % 2 == 1;
  view.screen.transform = CATransform3DIdentity;
  view.screen.bounds = CGRectMake(0, 0, side ? n[3] : n[2], side ? n[2] : n[3]);
  view.screen.position = CGPointMake(n[0] - n[4] + n[2] / 2, n[1] - n[5] + n[3] / 2);
  view.screen.transform = CATransform3DMakeRotation(-turn * M_PI_2, 0, 0, 1);
  view.screen.cornerRadius = n[8];
  view.screen.contentsScale = content.window.backingScaleFactor;
  id surface = surfaces[device];
  if (view.screen.contents != surface) view.screen.contents = surface;
  [CATransaction commit];
  napi_create_double(env, surface ? 1 : 0, &result);
  return result;
}

/// `screenHide(id)`: the view's layers go. The device's surface stays: its helper hands it over once, and a view
/// shown again later draws it at once.
static napi_value screen_hide(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], undefined;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_get_undefined(env, &undefined);
  NSString *key = argc == 1 ? text(env, argv[0]) : nil;
  BrigadierScreen *view = key ? views[key] : nil;
  if (!view) return undefined;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  [view.clip removeFromSuperlayer];
  [CATransaction commit];
  [views removeObjectForKey:key];
  return undefined;
}

/// `screensDrawn()`: how many frames the helpers' surfaces have shown so far, to tell a native view's rate.
static napi_value screens_drawn(napi_env env, __unused napi_callback_info info) {
  napi_value value;
  napi_create_double(env, drawn, &value);
  return value;
}

void brigadier_screens(napi_env env, napi_value exports) {
  struct {
    const char *name;
    napi_callback call;
  } calls[] = {{"screensService", screens_service}, {"screensReady", screens_ready}, {"screenShow", screen_show}, {"screenHide", screen_hide},
               {"screensDrawn", screens_drawn}};
  for (size_t i = 0; i < sizeof calls / sizeof *calls; i++) {
    napi_value function;
    if (napi_create_function(env, calls[i].name, AUTO_LENGTH, calls[i].call, NULL, &function) == 0)
      napi_set_named_property(env, exports, calls[i].name, function);
  }
}
