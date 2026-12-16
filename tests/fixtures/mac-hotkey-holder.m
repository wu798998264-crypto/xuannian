#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

// Two normal Carbon registrations can share a combination. Reserve the
// fixtures exclusively so the OS, rather than a mocked API, rejects a clash.
int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        [NSApplication sharedApplication];
        NSString *folder = [NSString stringWithUTF8String:argv[1]];
        NSString *ready = [folder stringByAppendingPathComponent:@"ready"];
        NSString *release = [folder stringByAppendingPathComponent:@"release"];
        EventHotKeyRef held[2] = { NULL, NULL };
        UInt32 codes[] = { kVK_ANSI_D, kVK_ANSI_P };
        UInt32 mods[] = { controlKey | optionKey, cmdKey | optionKey | shiftKey };
        for (UInt32 i=0; i<2; i++) {
            EventHotKeyID id = { 'XNQA', i+1 };
            OSStatus status = RegisterEventHotKey(codes[i], mods[i], id, GetApplicationEventTarget(),
                                                  kEventHotKeyExclusive, &held[i]);
            if (status != noErr) {
                fprintf(stderr, "Exclusive reservation %u failed (%d)\n", (unsigned)i, (int)status);
                return 2;
            }
        }
        [@"ready" writeToFile:ready atomically:YES encoding:NSUTF8StringEncoding error:nil];
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:90];
        while (![NSFileManager.defaultManager fileExistsAtPath:release] && deadline.timeIntervalSinceNow > 0) {
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        }
        for (int i=0; i<2; i++) UnregisterEventHotKey(held[i]);
        return 0;
    }
}
