#import <ApplicationServices/ApplicationServices.h>
#import <Foundation/Foundation.h>
#include <stdint.h>
#include <stdio.h>

// Supply bytes for each flavor directly to the pasteboard server. Receivers
// can then read every URL even after this process and the app have quit.
static OSStatus writeFiles(NSArray<NSData *> *urls, NSData *text) {
    PasteboardRef board = NULL;
    OSStatus status = PasteboardCreate(kPasteboardClipboard, &board);
    if (status != noErr) return status;
    status = PasteboardClear(board);
    if (status == noErr) PasteboardSynchronize(board);
    for (NSUInteger i = 0; i < urls.count && status == noErr; i++) {
        PasteboardItemID item = (PasteboardItemID)(uintptr_t)(i + 1);
        status = PasteboardPutItemFlavor(board, item, CFSTR("public.file-url"),
            (__bridge CFDataRef)urls[i], kPasteboardFlavorNoFlags);
        if (i == 0 && text.length && status == noErr) {
            status = PasteboardPutItemFlavor(board, item, CFSTR("public.utf8-plain-text"),
                (__bridge CFDataRef)text, kPasteboardFlavorNoFlags);
        }
    }
    CFRelease(board);
    return status;
}

int main(void) {
    @autoreleasepool {
        NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        id payload = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
        if (![payload isKindOfClass:NSDictionary.class]) return 1;
        NSArray *files = payload[@"files"];
        NSString *text = payload[@"text"];
        if (![files isKindOfClass:NSArray.class] || !files.count || ![text isKindOfClass:NSString.class]) return 1;
        NSMutableArray<NSData *> *urls = [NSMutableArray arrayWithCapacity:files.count];
        for (NSString *file in files) {
            if (![file isKindOfClass:NSString.class] || !file.isAbsolutePath) return 1;
            BOOL isDirectory = NO;
            if (![NSFileManager.defaultManager fileExistsAtPath:file isDirectory:&isDirectory]) return 1;
            NSURL *url = [NSURL fileURLWithPath:file isDirectory:isDirectory];
            [urls addObject:[url.absoluteString dataUsingEncoding:NSUTF8StringEncoding]];
        }
        OSStatus status = writeFiles(urls, [text dataUsingEncoding:NSUTF8StringEncoding]);
        if (status == noErr) return 0;
        fprintf(stderr, "Could not copy files to the macOS pasteboard (%d)\n", (int)status);
        return 1;
    }
}
