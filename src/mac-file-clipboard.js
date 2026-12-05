const { execFile } = require('child_process');

const writePasteboardScript = `
ObjC.import('AppKit');
function jsString(value) {
  return typeof value === 'string' ? value : ObjC.unwrap(value);
}
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const payload = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
  const urls = $.NSMutableArray.array;
  const expectedURLs = [];
  for (const file of payload.files) {
    const url = $.NSURL.fileURLWithPath($(file));
    urls.addObject(url);
    expectedURLs.push(jsString(url.absoluteString));
  }
  const pasteboard = $.NSPasteboard.generalPasteboard;
  pasteboard.clearContents;
  if (!pasteboard.writeObjects(urls)) throw new Error('Could not write file URLs');
  if (payload.text && !pasteboard.setStringForType($(payload.text), $.NSPasteboardTypeString)) {
    throw new Error('Could not write accompanying text');
  }

  // Materialize every representation before this short-lived writer exits.
  const written = pasteboard.pasteboardItems;
  if (Number(written.count) !== payload.files.length) {
    throw new Error('Expected ' + payload.files.length + ' pasteboard items, got ' + written.count);
  }
  for (let i = 0; i < payload.files.length; i++) {
    const item = written.objectAtIndex(i);
    const bytes = item.dataForType($.NSPasteboardTypeFileURL);
    const value = $.NSString.alloc.initWithDataEncoding(bytes, $.NSUTF8StringEncoding);
    if (jsString(value) !== expectedURLs[i]) throw new Error('Incorrect pasteboard URL at index ' + i);
  }
  if (payload.text && jsString(pasteboard.stringForType($.NSPasteboardTypeString)) !== payload.text) {
    throw new Error('Incorrect accompanying text');
  }
}
`;

function writeMacFilesToClipboard(files, text) {
  return new Promise((resolve) => {
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', writePasteboardScript],
      { timeout: 10000, maxBuffer: 4096 }, (error, _stdout, stderr) => {
        if (error) console.warn('macOS file clipboard write failed', String(stderr || error.code || '').trim());
        resolve(!error);
      });
    child.stdin.on('error', () => resolve(false));
    child.stdin.end(JSON.stringify({ files, text }), 'utf8');
  });
}

module.exports = { writeMacFilesToClipboard };
