// Apple's own passkey window (Touch ID, iCloud Keychain) for a web page: Electron has no call for it. Apple lets only
// a browser it approved ask for any site, by an entitlement in the app's signature, so everything here first asks
// whether the running app has it. Rust has checked the site and written the request (crates/cli/src/passkey_device/apple.rs).
#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#import <Security/Security.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_threadsafe_function_call_js)(napi_env, napi_value, void *, void *);

extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
extern int napi_get_value_uint32(napi_env, napi_value, uint32_t *);
extern int napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern int napi_create_uint32(napi_env, uint32_t, napi_value *);
extern int napi_get_boolean(napi_env, bool, napi_value *);
extern int napi_get_undefined(napi_env, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern int napi_call_function(napi_env, napi_value, napi_value, size_t, const napi_value *, napi_value *);
extern int napi_create_threadsafe_function(napi_env, napi_value, napi_value, napi_value, size_t, size_t, void *, void *, void *,
                                           napi_threadsafe_function_call_js, napi_threadsafe_function *);
extern int napi_call_threadsafe_function(napi_threadsafe_function, void *, int);
extern int napi_release_threadsafe_function(napi_threadsafe_function, int);

#define AUTO_LENGTH SIZE_MAX

/// Whether the running app's signature has Apple's leave to ask for any site's passkeys.
static bool entitled(void) {
  SecTaskRef task = SecTaskCreateFromSelf(NULL);
  if (!task) return false;
  id value = CFBridgingRelease(SecTaskCopyValueForEntitlement(task, CFSTR("com.apple.developer.web-browser.public-key-credential"), NULL));
  CFRelease(task);
  return [value isEqual:@YES];
}

static NSString *encoded(NSData *data) {
  NSString *text = [data base64EncodedStringWithOptions:0];
  text = [[text stringByReplacingOccurrencesOfString:@"+" withString:@"-"] stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
  return [text stringByReplacingOccurrencesOfString:@"=" withString:@""];
}

static NSData *decoded(NSString *text) {
  text = [[text stringByReplacingOccurrencesOfString:@"-" withString:@"+"] stringByReplacingOccurrencesOfString:@"_" withString:@"/"];
  NSUInteger length = (text.length + 3) / 4 * 4;
  return [[NSData alloc] initWithBase64EncodedString:[text stringByPaddingToLength:length withString:@"=" startingAtIndex:0] options:0];
}

/// `{first, second}` as the site gave them: Apple hashes them itself, as WebAuthn has it.
API_AVAILABLE(macos(15.0))
static ASAuthorizationPublicKeyCredentialPRFAssertionInputValues *salts(NSDictionary *given) {
  if (!given) return nil;
  NSString *second = given[@"second"];
  return [[ASAuthorizationPublicKeyCredentialPRFAssertionInputValues alloc] initWithSaltInput1:decoded(given[@"first"])
                                                                                    saltInput2:second ? decoded(second) : nil];
}

static NSDictionary *outputs(NSData *first, NSData *second) {
  return second ? @{@"first" : encoded(first), @"second" : encoded(second)} : @{@"first" : encoded(first)};
}

/// One page's request, from macOS's leave to its answer. All of it runs on the main thread.
API_AVAILABLE(macos(13.5))
@interface BrigadierPasskey : NSObject <ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding>
@property NSNumber *number;
@property NSDictionary *request;
@property NSWindow *window;
@property ASAuthorizationController *controller;
/// NULL once it has answered or was cancelled.
@property napi_threadsafe_function callback;
@end

/// The requests at work, by number. A cancelled one stays until its window says it closed.
static NSMutableDictionary<NSNumber *, id> *passkeys;

@implementation BrigadierPasskey

/// Answers the app, once; `nil` for one the app itself cancelled.
- (void)end:(NSDictionary *)answer {
  napi_threadsafe_function callback = self.callback;
  self.callback = NULL;
  if (!callback) return;
  if (answer) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:answer options:0 error:nil];
    char *text = strndup(json.bytes, json.length);
    if (napi_call_threadsafe_function(callback, text, 0) != 0) free(text);
  }
  napi_release_threadsafe_function(callback, 0);
}

- (void)finish:(NSDictionary *)answer {
  [self end:answer];
  // Let go only after macOS's own call into this has returned.
  dispatch_async(dispatch_get_main_queue(), ^{
    [passkeys removeObjectForKey:self.number];
  });
}

- (void)cancel {
  if (!self.callback) return;
  if (!self.controller) return [self finish:nil];
  [self end:nil];
  [self.controller cancel];
}

/// Runs the next step on the main thread, unless the request ended meanwhile. The page picks much of a request, and
/// what AuthenticationServices won't take may throw: that ends the request, never the app.
- (void)then:(void (^)(void))step {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self.callback) return;
    @try {
      step();
    } @catch (NSException *exception) {
      NSLog(@"Apple's passkey window: %@", exception);
      [self finish:@{@"error" : @(ASAuthorizationErrorUnknown)}];
    }
  });
}

- (void)start {
  ASAuthorizationWebBrowserPublicKeyCredentialManager *manager = [ASAuthorizationWebBrowserPublicKeyCredentialManager new];
  [self then:^{
    // Asks the person the first time only; after that it says what they said.
    [manager requestAuthorizationForPublicKeyCredentials:^(ASAuthorizationWebBrowserPublicKeyCredentialManagerAuthorizationState state) {
      [self then:^{
        if (state != ASAuthorizationWebBrowserPublicKeyCredentialManagerAuthorizationStateAuthorized) return [self finish:@{@"error" : @"denied"}];
        if ([self.request[@"create"] boolValue]) return [self open:[self creation]];
        [manager platformCredentialsForRelyingParty:self.request[@"rpId"]
                                  completionHandler:^(NSArray<ASAuthorizationWebBrowserPlatformPublicKeyCredential *> *found) {
                                    [self then:^{
                                      [self signInWith:[found valueForKey:@"credentialID"]];
                                    }];
                                  }];
      }];
    }];
  }];
}

/// The page's real origin, from which macOS makes the client data its signature covers.
- (ASPublicKeyCredentialClientData *)clientData {
  ASPublicKeyCredentialClientData *data = [[ASPublicKeyCredentialClientData alloc] initWithChallenge:decoded(self.request[@"challenge"])
                                                                                              origin:self.request[@"origin"]];
  NSString *top = self.request[@"topOrigin"];
  data.topOrigin = top;
  data.crossOrigin = top ? ASPublicKeyCredentialClientDataCrossOriginValueCrossOrigin
                         : ASPublicKeyCredentialClientDataCrossOriginValueSameOriginWithAncestors;
  return data;
}

- (ASAuthorizationPlatformPublicKeyCredentialProvider *)provider {
  return [[ASAuthorizationPlatformPublicKeyCredentialProvider alloc] initWithRelyingPartyIdentifier:self.request[@"rpId"]];
}

- (ASAuthorizationPublicKeyCredentialUserVerificationPreference)verification {
  NSString *wanted = self.request[@"verification"];
  if ([wanted isEqual:@"required"]) return ASAuthorizationPublicKeyCredentialUserVerificationPreferenceRequired;
  if ([wanted isEqual:@"discouraged"]) return ASAuthorizationPublicKeyCredentialUserVerificationPreferenceDiscouraged;
  return ASAuthorizationPublicKeyCredentialUserVerificationPreferencePreferred;
}

- (NSArray<ASAuthorizationPlatformPublicKeyCredentialDescriptor *> *)descriptors:(NSArray<NSData *> *)ids {
  NSMutableArray *all = [NSMutableArray array];
  for (NSData *each in ids) [all addObject:[[ASAuthorizationPlatformPublicKeyCredentialDescriptor alloc] initWithCredentialID:each]];
  return all;
}

/// The credentials the page named: those to sign in with, or those not to make again.
- (NSArray<NSData *> *)known {
  NSMutableArray *all = [NSMutableArray array];
  for (NSString *each in self.request[@"known"]) [all addObject:decoded(each)];
  return all;
}

- (ASAuthorizationRequest *)creation {
  NSDictionary *asked = self.request;
  ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest *request =
      [self.provider createCredentialRegistrationRequestWithClientData:self.clientData name:asked[@"userName"] userID:decoded(asked[@"userId"])];
  request.displayName = asked[@"displayName"];
  request.userVerificationPreference = self.verification;
  request.excludedCredentials = [self descriptors:self.known];
  // A phone is Brigadier's own card's to ask.
  request.shouldShowHybridTransport = NO;
  NSDictionary *blob = asked[@"largeBlob"], *prf = asked[@"prf"];
  if (@available(macOS 14.0, *)) {
    if (blob) {
      request.largeBlob = [[ASAuthorizationPublicKeyCredentialLargeBlobRegistrationInput alloc]
          initWithSupportRequirement:[blob[@"support"] isEqual:@"required"] ? ASAuthorizationPublicKeyCredentialLargeBlobSupportRequirementRequired
                                                                            : ASAuthorizationPublicKeyCredentialLargeBlobSupportRequirementPreferred];
    }
  }
  if (@available(macOS 15.0, *)) {
    if (prf) {
      request.prf = prf[@"eval"] ? [[ASAuthorizationPublicKeyCredentialPRFRegistrationInput alloc] initWithInputValues:salts(prf[@"eval"])]
                                 : [ASAuthorizationPublicKeyCredentialPRFRegistrationInput checkForSupport];
    }
  }
  return request;
}

/// `found` is every passkey this Mac has for the site; with none the page takes, Apple's window has nothing to show.
- (void)signInWith:(NSArray<NSData *> *)found {
  NSArray<NSData *> *known = self.known;
  NSArray<NSData *> *usable = known.count ? [known filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF IN %@", found]] : found;
  if (usable.count == 0) return [self finish:@{@"error" : @"none"}];
  ASAuthorizationPlatformPublicKeyCredentialAssertionRequest *request = [self.provider createCredentialAssertionRequestWithClientData:self.clientData];
  if (known.count) request.allowedCredentials = [self descriptors:usable];
  request.userVerificationPreference = self.verification;
  request.shouldShowHybridTransport = NO;
  NSDictionary *blob = self.request[@"largeBlob"], *prf = self.request[@"prf"];
  if (@available(macOS 14.0, *)) {
    if ([blob[@"read"] isEqual:@YES]) {
      request.largeBlob = [[ASAuthorizationPublicKeyCredentialLargeBlobAssertionInput alloc]
          initWithOperation:ASAuthorizationPublicKeyCredentialLargeBlobAssertionOperationRead];
    } else if (blob[@"write"]) {
      request.largeBlob = [[ASAuthorizationPublicKeyCredentialLargeBlobAssertionInput alloc]
          initWithOperation:ASAuthorizationPublicKeyCredentialLargeBlobAssertionOperationWrite];
      request.largeBlob.dataToWrite = decoded(blob[@"write"]);
    }
  }
  if (@available(macOS 15.0, *)) {
    NSDictionary<NSString *, NSDictionary *> *own = prf[@"evalByCredential"];
    NSMutableDictionary *each = [NSMutableDictionary dictionary];
    for (NSString *text in own) {
      NSData *credential = decoded(text);
      if (credential && [usable containsObject:credential]) each[credential] = salts(own[text]);
    }
    if (prf[@"eval"] || each.count) {
      request.prf = [[ASAuthorizationPublicKeyCredentialPRFAssertionInput alloc] initWithInputValues:salts(prf[@"eval"])
                                                                            perCredentialInputValues:each.count ? each : nil];
    }
  }
  [self open:request];
}

- (void)open:(ASAuthorizationRequest *)request {
  self.controller = [[ASAuthorizationController alloc] initWithAuthorizationRequests:@[ request ]];
  self.controller.delegate = self;
  self.controller.presentationContextProvider = self;
  [self.controller performRequests];
}

- (ASPresentationAnchor)presentationAnchorForAuthorizationController:(__unused ASAuthorizationController *)controller {
  return self.window;
}

- (void)authorizationController:(__unused ASAuthorizationController *)controller didCompleteWithError:(NSError *)error {
  BOOL known = [error.domain isEqual:ASAuthorizationErrorDomain];
  [self finish:@{@"error" : @(known ? error.code : ASAuthorizationErrorUnknown), @"message" : error.localizedDescription ?: @""}];
}

- (void)authorizationController:(__unused ASAuthorizationController *)controller didCompleteWithAuthorization:(ASAuthorization *)authorization {
  id credential = authorization.credential;
  NSMutableDictionary *extensions = [NSMutableDictionary dictionary];
  if ([credential isKindOfClass:ASAuthorizationPlatformPublicKeyCredentialRegistration.class]) {
    ASAuthorizationPlatformPublicKeyCredentialRegistration *made = credential;
    if (@available(macOS 14.0, *)) {
      if (made.largeBlob) extensions[@"largeBlob"] = @{@"supported" : made.largeBlob.isSupported ? @YES : @NO};
    }
    if (@available(macOS 15.0, *)) {
      if (made.prf.first) extensions[@"prf"] = @{@"enabled" : made.prf.isSupported ? @YES : @NO, @"results" : outputs(made.prf.first, made.prf.second)};
      else if (made.prf) extensions[@"prf"] = @{@"enabled" : made.prf.isSupported ? @YES : @NO};
    }
    return [self finish:@{
      @"clientData" : encoded(made.rawClientDataJSON),
      @"id" : encoded(made.credentialID),
      @"attestation" : encoded(made.rawAttestationObject ?: NSData.data),
      @"extensions" : extensions,
    }];
  }
  if (![credential isKindOfClass:ASAuthorizationPlatformPublicKeyCredentialAssertion.class]) {
    return [self finish:@{@"error" : @(ASAuthorizationErrorInvalidResponse)}];
  }
  ASAuthorizationPlatformPublicKeyCredentialAssertion *signedIn = credential;
  if (@available(macOS 14.0, *)) {
    NSDictionary *asked = self.request[@"largeBlob"];
    if ([asked[@"read"] isEqual:@YES]) {
      NSData *read = signedIn.largeBlob.readData;
      extensions[@"largeBlob"] = read ? @{@"blob" : encoded(read)} : @{};
    } else if (asked[@"write"]) {
      extensions[@"largeBlob"] = @{@"written" : signedIn.largeBlob.didWrite ? @YES : @NO};
    }
  }
  if (@available(macOS 15.0, *)) {
    if (signedIn.prf) extensions[@"prf"] = @{@"results" : outputs(signedIn.prf.first, signedIn.prf.second)};
  }
  [self finish:@{
    @"clientData" : encoded(signedIn.rawClientDataJSON),
    @"id" : encoded(signedIn.credentialID),
    @"authData" : encoded(signedIn.rawAuthenticatorData),
    @"signature" : encoded(signedIn.signature),
    @"user" : encoded(signedIn.userID ?: NSData.data),
    @"extensions" : extensions,
  }];
}

@end

static void deliver_answer(napi_env env, napi_value callback, __unused void *context, void *data) {
  if (env && callback) {
    napi_value answer, undefined;
    napi_create_string_utf8(env, data, AUTO_LENGTH, &answer);
    napi_get_undefined(env, &undefined);
    napi_call_function(env, undefined, callback, 1, &answer, NULL);
  }
  free(data);
}

/// `passkeysAllowed()`: whether Apple's window may be used: the app is signed for it, and the person hasn't said no in
/// macOS's question or System Settings. True before macOS has asked: `passkey` has it ask.
static napi_value passkeys_allowed(napi_env env, __unused napi_callback_info info) {
  bool allowed = false;
  @autoreleasepool {
    if (@available(macOS 13.5, *)) {
      allowed = entitled() && [ASAuthorizationWebBrowserPublicKeyCredentialManager new].authorizationStateForPlatformCredentials !=
                                  ASAuthorizationWebBrowserPublicKeyCredentialManagerAuthorizationStateDenied;
    }
  }
  napi_value value;
  napi_get_boolean(env, allowed, &value);
  return value;
}

/// `passkey(nativeHandle, request, done)`: opens Apple's window over that BrowserWindow's and gives `done` its answer as
/// JSON, once: the credential, or `error`, which is `none`, `denied` or an ASAuthorizationError's code. The number it
/// returns is for `passkeyCancel`; 0 when it couldn't start.
static napi_value passkey(napi_env env, napi_callback_info info) {
  static uint32_t last = 0;
  size_t argc = 3, length = 0;
  napi_value argv[3], name, result;
  void *handle = NULL;
  uint32_t number = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  @autoreleasepool {
    if (@available(macOS 13.5, *)) {
      if (argc == 3 && napi_get_buffer_info(env, argv[0], &handle, &length) == 0 && length >= sizeof(void *) &&
          napi_get_value_string_utf8(env, argv[1], NULL, 0, &length) == 0) {
        NSWindow *window = ((__bridge NSView *)(*(void **)handle)).window;
        NSMutableData *text = [NSMutableData dataWithLength:length + 1];
        napi_get_value_string_utf8(env, argv[1], text.mutableBytes, length + 1, &length);
        text.length = length;
        BrigadierPasskey *made = [BrigadierPasskey new];
        made.request = [NSJSONSerialization JSONObjectWithData:text options:0 error:nil];
        made.window = window;
        napi_threadsafe_function callback = NULL;
        napi_create_string_utf8(env, "passkey", AUTO_LENGTH, &name);
        if (window && made.request &&
            napi_create_threadsafe_function(env, argv[2], NULL, name, 0, 1, NULL, NULL, NULL, deliver_answer, &callback) == 0) {
          number = ++last;
          made.callback = callback;
          made.number = @(number);
          if (!passkeys) passkeys = [NSMutableDictionary dictionary];
          passkeys[made.number] = made;
          [made start];
        }
      }
    }
  }
  napi_create_uint32(env, number, &result);
  return result;
}

/// `passkeyCancel(number)`: closes that window, and `done` never hears of it; nothing for one that has answered.
static napi_value passkey_cancel(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], undefined;
  uint32_t number = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (@available(macOS 13.5, *)) {
    if (argc == 1 && napi_get_value_uint32(env, argv[0], &number) == 0) [(BrigadierPasskey *)passkeys[@(number)] cancel];
  }
  napi_get_undefined(env, &undefined);
  return undefined;
}

void brigadier_passkeys(napi_env env, napi_value exports) {
  struct {
    const char *name;
    napi_callback call;
  } calls[] = {
      {"passkeysAllowed", passkeys_allowed},
      {"passkey", passkey},
      {"passkeyCancel", passkey_cancel},
  };
  for (size_t i = 0; i < sizeof calls / sizeof *calls; i++) {
    napi_value function;
    if (napi_create_function(env, calls[i].name, AUTO_LENGTH, calls[i].call, NULL, &function) == 0) {
      napi_set_named_property(env, exports, calls[i].name, function);
    }
  }
}
