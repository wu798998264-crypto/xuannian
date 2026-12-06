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
if mode == "swift" {
    let items = CommandLine.arguments.dropFirst(2).enumerated().map { index, path -> NSPasteboardItem in
        let item = NSPasteboardItem()
        item.setString(URL(fileURLWithPath: path).absoluteString, forType: .fileURL)
        if index == 0 { item.setString("中文🎵 mixed text", forType: .string) }
        return item
    }
    board.clearContents()
    print("wrote", board.writeObjects(items))
}
let items = board.pasteboardItems ?? []
print("read files", items.compactMap { $0.string(forType: .fileURL) }, "types", items.map(\\.types), "text", board.string(forType: .string) ?? "nil")
let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
print("url objects", urls.map(\\.path))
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
 for(const mode of Array(30).fill('release')) {
   console.log('MODE',mode);
   if(mode==='release' && !await writeMacFilesToClipboard(files,text)) throw Error('Could not write clipboard');
   if(mode==='release') console.log('Native writer exited');
   else if(mode==='swift') execFileSync(reader, ['swift',...files], {stdio:'inherit'});
   else console.log(execFileSync('/usr/bin/osascript',['-l','JavaScript','-e',js,mode,text,...files],{encoding:'utf8'}));
   const result=execFileSync(reader, ['read'], {encoding:'utf8'});
   const received=result.split('\n').find(line=>line.startsWith('url objects '));
   if(!received || JSON.parse(received.slice('url objects '.length)).length !== files.length || !result.includes(text)) throw Error(result);
   console.log('Checked text and all file URLs');
 }
})().catch(err=>{console.error(err);process.exitCode=1});
