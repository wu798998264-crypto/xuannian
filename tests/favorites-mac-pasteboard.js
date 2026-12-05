const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { fileURLToPath } = require('node:url');

// Use a separate native reader so mocked Electron clipboard methods or a
// renderer success message alone cannot make the transfer test pass.
const readPasteboard = `
import AppKit
import Foundation

let board = NSPasteboard.general
let changeCount = board.changeCount
if ProcessInfo.processInfo.environment["XUANNIAN_TRANSFER_PASTEBOARD_MODE"] == "count" {
    print(changeCount)
} else {
    let items = board.pasteboardItems ?? []
    let urls = items.compactMap { $0.string(forType: .fileURL) }
    let objects = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [NSURL] ?? []
    let snapshot: [String: Any] = [
        "count": changeCount,
        "urls": urls,
        "objectURLs": objects.map { ($0 as URL).absoluteString },
        "types": items.map { $0.types.map { $0.rawValue } },
        "legacyPaths": board.propertyList(forType: NSPasteboard.PasteboardType("NSFilenamesPboardType")) as? [String] ?? [],
        "text": board.string(forType: .string) ?? ""
    ]
    let data = try JSONSerialization.data(withJSONObject: snapshot)
    FileHandle.standardOutput.write(data)
}
`;

function readNativeBoard(mode) {
  return JSON.parse(execFileSync('/usr/bin/swift', ['-e', readPasteboard], {
    encoding: 'utf8', timeout: 60000,
    env: { ...process.env, XUANNIAN_TRANSFER_PASTEBOARD_MODE: mode },
  }));
}

async function verifyMacFavoritePasteboard({ evaluate, incoming, trace = console.log }) {
  const rendererPaths = await evaluate(`noteFilePathsForCopy(noteItemsSource().find(item => item.id === ${JSON.stringify(incoming.id)}))`);
  assert.deepEqual(rendererPaths, incoming.attachments.map(item => item.path),
    'the selected card must offer every imported path to the native clipboard');
  trace(`Verified ${rendererPaths.length} paths selected by the renderer before clicking the attachment card`);
  await evaluate(`(() => {
    const card = document.querySelector('[data-note-card="' + CSS.escape(${JSON.stringify(incoming.id)}) + '"]');
    if (!card) throw Error('Cannot find the imported attachment card');
    document.querySelector('#toast').textContent = '';
    card.click();
  })()`);
  trace('Clicked imported attachment card, waiting for copy feedback');
  const deadline = Date.now() + 20000;
  let feedback;
  while (!(feedback = await evaluate("document.querySelector('#toast').textContent"))) {
    if (Date.now() >= deadline) throw Error('No feedback after clicking the imported attachment card');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.match(feedback, /附件已(复制|粘贴)|已复制文件夹/, 'the UI must report copying the attachments');
  trace('Confirmed attachment copy feedback from the renderer');
  return { paths: incoming.attachments.map(item => item.path), text: incoming.content };
}

// These functions belong to the Node driver. An AppKit subprocess launched
// by Electron can affect the lifetime of its UI on hosted macOS runners.
function verifyNativeContents(previous, expected) {
  const actual = readNativeBoard('contents');
  console.log('Mac pasteboard representations:', JSON.stringify({
    itemTypes: actual.types, itemURLs: actual.urls.length,
    nativeObjects: actual.objectURLs.length, legacyFileNames: actual.legacyPaths.length,
  }));
  assert(actual.count > previous, 'clicking the imported card must change the native pasteboard');
  assert.equal(actual.text, expected.text, 'pasted text must preserve the imported multiline prompt');
  const canonical = file => fs.realpathSync.native(file).normalize('NFC');
  assert.deepEqual(actual.urls.map(url => canonical(fileURLToPath(url))), expected.paths.map(canonical),
    'native file URLs must reference every verified receiver-side attachment, in order');
  assert.deepEqual(actual.objectURLs.map(url => canonical(fileURLToPath(url))), expected.paths.map(canonical),
    'an AppKit client reading file URL objects must receive every verified attachment');
  console.log(`Verified macOS pasteboard text and all ${expected.paths.length} imported file URLs after clicking the favorite card`);
}

module.exports = verifyMacFavoritePasteboard;
module.exports.readNativeCount = () => readNativeBoard('count');
module.exports.verifyNativeContents = verifyNativeContents;
