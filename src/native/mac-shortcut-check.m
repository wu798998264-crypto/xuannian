#import <Carbon/Carbon.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#define NAPI_VERSION 8
#include <node_api.h>

// Electron registers ordinary (nonexclusive) Carbon shortcuts. This may
// succeed even while an exclusive registration prevents delivery. Test
// availability briefly, never retain a reservation or observe key events.
static NSInteger physicalKey(NSString *name) {
    static const UInt32 letters[] = {
        kVK_ANSI_A,kVK_ANSI_B,kVK_ANSI_C,kVK_ANSI_D,kVK_ANSI_E,kVK_ANSI_F,kVK_ANSI_G,
        kVK_ANSI_H,kVK_ANSI_I,kVK_ANSI_J,kVK_ANSI_K,kVK_ANSI_L,kVK_ANSI_M,kVK_ANSI_N,
        kVK_ANSI_O,kVK_ANSI_P,kVK_ANSI_Q,kVK_ANSI_R,kVK_ANSI_S,kVK_ANSI_T,kVK_ANSI_U,
        kVK_ANSI_V,kVK_ANSI_W,kVK_ANSI_X,kVK_ANSI_Y,kVK_ANSI_Z
    };
    static const UInt32 digits[] = {
        kVK_ANSI_0,kVK_ANSI_1,kVK_ANSI_2,kVK_ANSI_3,kVK_ANSI_4,
        kVK_ANSI_5,kVK_ANSI_6,kVK_ANSI_7,kVK_ANSI_8,kVK_ANSI_9
    };
    if (name.length == 1) {
        unichar c = [name characterAtIndex:0];
        if (c >= 'A' && c <= 'Z') return letters[c-'A'];
        if (c >= '0' && c <= '9') return digits[c-'0'];
    }
    static const UInt32 functions[] = {
        kVK_F1,kVK_F2,kVK_F3,kVK_F4,kVK_F5,kVK_F6,kVK_F7,kVK_F8,kVK_F9,kVK_F10,
        kVK_F11,kVK_F12,kVK_F13,kVK_F14,kVK_F15,kVK_F16,kVK_F17,kVK_F18,kVK_F19,kVK_F20
    };
    if ([name hasPrefix:@"F"] && name.length > 1) {
        NSInteger n = [name substringFromIndex:1].integerValue;
        if (n >= 1 && n <= 20) return functions[n-1];
    }
    NSDictionary *others = @{
        @"Space":@(kVK_Space), @"Enter":@(kVK_Return), @"Tab":@(kVK_Tab), @"Escape":@(kVK_Escape),
        @"Left":@(kVK_LeftArrow), @"Right":@(kVK_RightArrow), @"Up":@(kVK_UpArrow), @"Down":@(kVK_DownArrow),
        @"Home":@(kVK_Home), @"End":@(kVK_End), @"PageUp":@(kVK_PageUp), @"PageDown":@(kVK_PageDown),
        @"Backspace":@(kVK_Delete), @"Delete":@(kVK_ForwardDelete), @"-":@(kVK_ANSI_Minus),
        @"=":@(kVK_ANSI_Equal), @"[":@(kVK_ANSI_LeftBracket), @"]":@(kVK_ANSI_RightBracket),
        @"\\":@(kVK_ANSI_Backslash), @";":@(kVK_ANSI_Semicolon), @"'":@(kVK_ANSI_Quote),
        @",":@(kVK_ANSI_Comma), @".":@(kVK_ANSI_Period), @"/":@(kVK_ANSI_Slash), @"\x60":@(kVK_ANSI_Grave)
    };
    return others[name] ? [others[name] integerValue] : -1;
}

static BOOL available(NSString *accelerator) {
    NSArray *parts = [accelerator componentsSeparatedByString:@"+"];
    NSInteger code = physicalKey(parts.lastObject);
    if (code < 0) return YES; // Leave unmapped keys to Electron.
    UInt32 flags = 0;
    if ([parts containsObject:@"Control"]) flags |= controlKey;
    if ([parts containsObject:@"Command"]) flags |= cmdKey;
    if ([parts containsObject:@"Alt"]) flags |= optionKey;
    if ([parts containsObject:@"Shift"]) flags |= shiftKey;
    CFArrayRef raw = NULL;
    if (CopySymbolicHotKeys(&raw) == noErr && raw) {
        NSArray *reserved = CFBridgingRelease(raw);
        for (NSDictionary *item in reserved) {
            if ([item[(__bridge NSString *)kHISymbolicHotKeyEnabled] boolValue] &&
                [item[(__bridge NSString *)kHISymbolicHotKeyCode] integerValue] == code &&
                [item[(__bridge NSString *)kHISymbolicHotKeyModifiers] unsignedIntValue] == flags) return NO;
        }
    }
    EventHotKeyRef ref = NULL;
    EventHotKeyID shortcutID = { 'XNCK', 1 };
    OSStatus status = RegisterEventHotKey((UInt32)code, flags, shortcutID, GetApplicationEventTarget(),
                                         kEventHotKeyExclusive, &ref);
    if (status == noErr) UnregisterEventHotKey(ref);
    return status != eventHotKeyExistsErr;
}

static napi_value check(napi_env env, napi_callback_info info) {
    size_t count = 1, length = 0;
    napi_value input, result;
    char buffer[128];
    napi_get_cb_info(env, info, &count, &input, NULL, NULL);
    if (count != 1 || napi_get_value_string_utf8(env, input, buffer, sizeof(buffer), &length) != napi_ok ||
        !length || length >= sizeof(buffer)-1 || ![NSThread isMainThread]) {
        napi_throw_type_error(env, NULL, "Expected an accelerator on the main thread");
        return NULL;
    }
    @autoreleasepool {
        napi_get_boolean(env, available([NSString stringWithUTF8String:buffer]), &result);
    }
    return result;
}

// A user click in the non-activating panel may paste only to the same
// foreground app. Never activate another app or ask for permissions here.
static napi_value frontmost(napi_env env, napi_callback_info info) {
    napi_value value;
    napi_create_int32(env, NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier, &value);
    return value;
}

static napi_value paste(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value input, result;
    int32_t pid = 0;
    napi_get_cb_info(env, info, &count, &input, NULL, NULL);
    BOOL ok = count == 1 && napi_get_value_int32(env, input, &pid) == napi_ok &&
        pid > 0 && pid != NSProcessInfo.processInfo.processIdentifier &&
        pid == NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier && AXIsProcessTrusted();
    if (ok) {
        CGEventRef down = CGEventCreateKeyboardEvent(NULL, kVK_ANSI_V, true);
        CGEventRef up = CGEventCreateKeyboardEvent(NULL, kVK_ANSI_V, false);
        ok = down && up;
        if (ok) {
            CGEventSetFlags(down, kCGEventFlagMaskCommand);
            CGEventSetFlags(up, kCGEventFlagMaskCommand);
            CGEventPostToPid(pid, down);
            CGEventPostToPid(pid, up);
        }
        if (down) CFRelease(down);
        if (up) CFRelease(up);
    }
    napi_get_boolean(env, ok, &result);
    return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
    napi_value function;
    napi_create_function(env, "available", NAPI_AUTO_LENGTH, check, NULL, &function);
    napi_set_named_property(env, exports, "available", function);
    napi_create_function(env, "frontmost", NAPI_AUTO_LENGTH, frontmost, NULL, &function);
    napi_set_named_property(env, exports, "frontmost", function);
    napi_create_function(env, "paste", NAPI_AUTO_LENGTH, paste, NULL, &function);
    napi_set_named_property(env, exports, "paste", function);
    return exports;
}
NAPI_MODULE(mac_shortcut_check, initialize)
