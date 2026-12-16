#import <AppKit/AppKit.h>
#include <node_api.h>

// Test-only input for this Electron process's own panel. Nothing is posted
// to the system event stream or to the external foreground fixture.
static napi_value clickPanel(napi_env env, napi_callback_info info) {
    size_t count = 3;
    napi_value args[3], result;
    int32_t windowID, x, y;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    if (count != 3 || napi_get_value_int32(env, args[0], &windowID) != napi_ok ||
        napi_get_value_int32(env, args[1], &x) != napi_ok ||
        napi_get_value_int32(env, args[2], &y) != napi_ok) {
        napi_throw_type_error(env, NULL, "Expected window number and content coordinates");
        return NULL;
    }
    @autoreleasepool {
        NSWindow *panel = [NSApp windowWithWindowNumber:windowID];
        NSView *content = panel.contentView;
        if (!panel || !panel.isVisible || !content || ![NSThread isMainThread]) {
            napi_throw_error(env, NULL, "Panel is not visible on the main thread");
            return NULL;
        }
        NSPoint local = NSMakePoint(x, content.isFlipped ? y : NSHeight(content.bounds)-y);
        NSPoint point = [content convertPoint:local toView:nil];
        if (!NSPointInRect(local, content.bounds)) {
            napi_throw_error(env, NULL, "Point outside panel");
            return NULL;
        }
        static NSInteger number = 1;
        for (NSNumber *type in @[@(NSEventTypeLeftMouseDown), @(NSEventTypeLeftMouseUp)]) {
            NSEvent *event = [NSEvent mouseEventWithType:type.unsignedIntegerValue
                location:point modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                windowNumber:panel.windowNumber context:nil eventNumber:number++
                clickCount:1 pressure:type.unsignedIntegerValue == NSEventTypeLeftMouseDown ? 1.0 : 0.0];
            [NSApp sendEvent:event];
        }
        napi_get_boolean(env, true, &result);
    }
    return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
    napi_value function;
    napi_create_function(env, "clickPanel", NAPI_AUTO_LENGTH, clickPanel, NULL, &function);
    napi_set_named_property(env, exports, "clickPanel", function);
    return exports;
}
NAPI_MODULE(quick_panel_click, initialize)
