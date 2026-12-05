const { execFile } = require('child_process');

const writePasteboardScript = `
ObjC.import('AppKit');
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const payload = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
  const items = $.NSMutableArray.array;
  for (let i = 0; i < payload.files.length; i++) {
    const item = $.NSPasteboardItem.alloc.init;
    const url = $.NSURL.fileURLWithPath($(payload.files[i]));
    if (!item.setStringForType(url.absoluteString, $.NSPasteboardTypeFileURL)) {
      throw new Error('Could not prepare file URL');
    }
    if (i === 0 && payload.text && !item.setStringForType($(payload.text), $.NSPasteboardTypeString)) {
      throw new Error('Could not prepare accompanying text');
    }
    items.addObject(item);
  }
  const pasteboard = $.NSPasteboard.generalPasteboard;
  pasteboard.clearContents;
  if (!pasteboard.writeObjects(items)) throw new Error('Could not write files to the pasteboard');

  // Materialize every representation before this short-lived writer exits.
  const written = pasteboard.pasteboardItems;
  if (written.count !== payload.files.length) throw new Error('Incomplete pasteboard item list');
  for (let i = 0; i < payload.files.length; i++) {
    const item = written.objectAtIndex(i);
    const url = item.stringForType($.NSPasteboardTypeFileURL);
    const expectedURL = $.NSURL.fileURLWithPath($(payload.files[i])).absoluteString;
    if (!url.isEqualToString(expectedURL)) throw new Error('Incomplete pasteboard file URL');
    if (i === 0 && payload.text && !item.stringForType($.NSPasteboardTypeString).isEqualToString($(payload.text))) {
      throw new Error('Incomplete pasteboard text');
    }
  }
}
`;

function writeMacFilesToClipboard(files, text) {
  return new Promise((resolve) => {
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', writePasteboardScript],
      { timeout: 10000, maxBuffer: 4096 }, (error, stdout, stderr) => { console.log('helper result:', stderr, stdout); resolve(!error); });
    child.stdin.on('error', () => resolve(false));
    child.stdin.end(JSON.stringify({ files, text }), 'utf8');
  });
}

module.exports = { writeMacFilesToClipboard };
