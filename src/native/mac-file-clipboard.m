#import <AppKit/AppKit.h>

int main(void) {
    @autoreleasepool {
        NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        id payload = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
        if (![payload isKindOfClass:NSDictionary.class]) return 1;
        NSArray *files = payload[@"files"];
        NSString *text = payload[@"text"];
        if (![files isKindOfClass:NSArray.class] || !files.count || ![text isKindOfClass:NSString.class]) return 1;
        for (NSString *file in files) {
            if (![file isKindOfClass:NSString.class] || !file.isAbsolutePath ||
                ![NSFileManager.defaultManager fileExistsAtPath:file]) return 1;
        }

        // Write the complete list as one property. AppKit supplies one public.file-url
        // per entry to modern clients, including after the writer exits.
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        NSArray *types = text.length ? @[NSFilenamesPboardType, NSPasteboardTypeString] : @[NSFilenamesPboardType];
        [board declareTypes:types owner:nil];
        if (![board setPropertyList:files forType:NSFilenamesPboardType]) return 1;
        if (text.length && ![board setString:text forType:NSPasteboardTypeString]) return 1;
        return 0;
    }
}
