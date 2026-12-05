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
    let snapshot: [String: Any] = [
        "count": changeCount,
        "urls": urls,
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

async function verifyMacFavoritePasteboard({ evaluate, incoming }) {
  const previous = readNativeBoard('count');
  await evaluate(`(() => {
    const card = document.querySelector('[data-note-card="' + CSS.escape(${JSON.stringify(incoming.id)}) + '"]');
    if (!card) throw Error('Cannot find the imported attachment card');
    document.querySelector('#toast').textContent = '';
    card.click();
  })()`);
  const deadline = Date.now() + 20000;
  while (!await evaluate("Boolean(document.querySelector('#toast').textContent)")) {
    if (Date.now() >= deadline) throw Error('No feedback after clicking the imported attachment card');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const actual = readNativeBoard('contents');
  assert(actual.count > previous, 'clicking the imported card must change the native pasteboard');
  assert.equal(actual.text, incoming.content, 'pasted text must preserve the imported multiline prompt');
  const canonical = file => fs.realpathSync.native(file).normalize('NFC');
  const expected = incoming.attachments.map(item => canonical(item.path));
  assert.deepEqual(actual.urls.map(url => canonical(fileURLToPath(url))), expected,
    'native file URLs must reference every verified receiver-side attachment, in order');
  console.log(`Verified macOS pasteboard text and all ${expected.length} imported file URLs after clicking the favorite card`);
}

module.exports = verifyMacFavoritePasteboard;
