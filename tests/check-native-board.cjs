const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { writeMacFilesToClipboard } = require('../src/mac-file-clipboard');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-file-'));
const files = ['收藏 #50% 图片 🎵.png', '同名#% & \'1.bin', '同名#% & \'2.bin', '参考 #50% 🎵'].map(p => path.join(dir, p));
for (const f of files.slice(0, 3)) fs.writeFileSync(f, 'test');
fs.mkdirSync(files[3]);
const text = '中文🎵 mixed text';
const swift = `
import AppKit
let board = NSPasteboard.general
let mode = CommandLine.arguments[1]
if mode != "read" {
    let files = Array(CommandLine.arguments.dropFirst(2))
    let legacy = NSPasteboard.PasteboardType("NSFilenamesPboardType")
    let items = CommandLine.arguments.dropFirst(2).enumerated().map { index, path -> NSPasteboardItem in
        let item = NSPasteboardItem()
        item.setString(URL(fileURLWithPath: path).absoluteString, forType: .fileURL)
        if index == 0 { item.setString("中文🎵 mixed text", forType: .string) }
        if mode == "both" && index == 0 { item.setPropertyList(files, forType: legacy) }
        return item
    }
    board.prepareForNewContents(with: .currentHostOnly)
    if mode == "legacy" || mode == "legacyFirst" {
      board.declareTypes([legacy, .string], owner: nil)
      print(board.setPropertyList(files, forType: legacy),board.setString("中文🎵 mixed text", forType: .string))
    } else {
      print("wrote", board.writeObjects(items))
      if mode == "legacyAfter" { print(board.setPropertyList(files, forType: legacy)) }
    }
    if mode == "observer" {
       let p=Process()
       p.executableURL=URL(fileURLWithPath:CommandLine.arguments[0])
       p.arguments=["read"]
       try p.run()
       while p.isRunning { RunLoop.current.run(until: Date().addingTimeInterval(0.005)) }
    }
}
let items = board.pasteboardItems ?? []
let itemURLs = items.compactMap { $0.string(forType: .fileURL) }.compactMap { URL(string: $0)?.path }
print("itemPaths", String(decoding: try JSONSerialization.data(withJSONObject: itemURLs), as: UTF8.self))
print("read files", items.compactMap { $0.string(forType: .fileURL) }, "types", items.map(\\.types), "text", board.string(forType: .string) ?? "nil")
let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
print("url objects", String(decoding: try JSONSerialization.data(withJSONObject: urls.map(\\.path)), as: UTF8.self))
`;
const swiftFile=path.join(dir, 'Pasteboard.swift');
fs.writeFileSync(swiftFile, swift);
const reader=path.join(dir, 'reader');
execFileSync('/usr/bin/swiftc', [swiftFile,'-o', reader], {stdio:'inherit'});
const js = `
ObjC.import('AppKit');
function run(argv) {
 const [mode,text,...paths] = argv;
 const pb=$.NSPasteboard.generalPasteboard;
 const items = $.NSMutableArray.array;
 for (let i=0;i<paths.length;i++) {
   const url=$.NSURL.fileURLWithPath($(paths[i]));
   if(mode.startsWith('items')) {
     const item=$.NSPasteboardItem.alloc.init;
     item.setStringForType(url.absoluteString,$.NSPasteboardTypeFileURL);
     if(!i) item.setStringForType($(text),$.NSPasteboardTypeString);
     items.addObject(item);
   } else items.addObject(url);
 }
 if(mode==='urlsAndText') items.addObject($(text));
 pb.clearContents;
 if(!pb.writeObjects(items)) throw Error('write failed');
 if(mode==='urlsSetText') pb.setStringForType($(text),$.NSPasteboardTypeString);
 if(mode==='urlsLegacy') pb.setPropertyListForType($(paths),$('NSFilenamesPboardType'));
 if(mode==='itemsForce') {
   const output=pb.pasteboardItems;
   for(let i=0;i<output.count;i++) output.objectAtIndex(i).dataForType($.NSPasteboardTypeFileURL);
   output.objectAtIndex(0).dataForType($.NSPasteboardTypeString);
 }
 return 'immediate item count: ' + pb.pasteboardItems.count;
}
`;
(async () => {
 for(const mode of ['release']) {
  let passed=0;
  for(let iteration=0;iteration<20;iteration++){
   const selected = iteration % 2 ? files.slice().reverse() : files;
   if(!await writeMacFilesToClipboard(selected,text)) throw Error('File write failed');
   const result=execFileSync(reader, ['read'], {encoding:'utf8'});
   const received=result.split('\n').find(line=>line.startsWith('url objects '));
   const itemPaths=JSON.parse(result.split('\n').find(line=>line.startsWith('itemPaths ')).slice('itemPaths '.length));
   const norm=a=>a.map(x=>fs.realpathSync(x));
   const actual=received && JSON.parse(received.slice('url objects '.length));
   if(actual && JSON.stringify(norm(actual))===JSON.stringify(norm(selected)) && JSON.stringify(norm(itemPaths))===JSON.stringify(norm(selected)) && result.includes(text)) passed++;
   else throw Error(result);
  }
  console.log('PASS RATE', mode, passed, 'of 20');
 }
})().catch(err=>{console.error(err);process.exitCode=1});
