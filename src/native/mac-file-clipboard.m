#import <AppKit/AppKit.h>

#include <string.h>

static int readFiles(NSPasteboard *board) {
    NSInteger before = board.changeCount;
    NSDictionary *options = @{ NSPasteboardURLReadingFileURLsOnlyKey: @YES };
    NSArray *urls = [board readObjectsForClasses:@[NSURL.class] options:options];
    NSMutableArray *paths = [NSMutableArray array];
    for (NSURL *url in urls) {
        if (url.isFileURL && url.path.isAbsolutePath) [paths addObject:url.path];
    }
    id legacy = [board propertyListForType:NSFilenamesPboardType];
    if ([legacy isKindOfClass:NSArray.class] && [legacy count] > paths.count) {
        NSMutableArray *all = [NSMutableArray array];
        for (id file in legacy) {
            if ([file isKindOfClass:NSString.class] && [file isAbsolutePath]) [all addObject:file];
        }
        if (all.count > paths.count) paths = all;
    }
    NSString *text = [board stringForType:NSPasteboardTypeString] ?: @"";
    if (!paths.count || before != board.changeCount) return 1;
    NSDictionary *payload = @{ @"files":paths, @"text":text, @"sequence":@(before) };
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:payload options:0 error:NULL];
    if (!bytes) return 1;
    [NSFileHandle.fileHandleWithStandardOutput writeData:bytes];
    return 0;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "--read")) return readFiles(NSPasteboard.generalPasteboard);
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
