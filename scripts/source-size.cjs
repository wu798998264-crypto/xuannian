'use strict';

// Count runtime sources by default. --project adds tests and build scripts.
// Use the same directories, file types and LF normalization in both trees.
const fs = require('node:fs');
const path = require('node:path');

function report(directory, project = false) {
  const root = path.resolve(directory);
  const list = dir => fs.readdirSync(path.join(root, dir), { withFileTypes:true })
    .flatMap(entry => entry.isDirectory() ? list(dir + '/' + entry.name)
      : entry.isFile() ? [dir + '/' + entry.name] : []);
  const files = [
    ...fs.readdirSync(root).filter(name => /\.(?:js|html)$/.test(name)),
    ...list('src'), ...list('integration'),
    ...(project ? [...list('tests'), ...list('scripts'), 'build/installer.nsh'] : []),
  ].filter(file => /\.(?:[cm]?js|html|css|cs|m|ts|py|swift|sh|nsh)$/.test(file)).sort();
  const totals = { lines:0, nonblank:0, bytes:0 };
  const reports = files.map(file => {
    const text = fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
    const rows = text.split('\n');
    if (rows.at(-1) === '') rows.pop();
    const item = { lines:rows.length, nonblank:rows.filter(row => row.trim()).length, bytes:Buffer.byteLength(text) };
    for (const key of Object.keys(totals)) totals[key] += item[key];
    return { file, ...item };
  });
  return { version:JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version, totals, reports };
}

if (require.main === module) {
  const paths = process.argv.slice(2).filter(value => !['--json','--project'].includes(value));
  const results = (paths.length ? paths : ['.']).map(dir => report(dir, process.argv.includes('--project')));
  if (process.argv.includes('--json')) console.log(JSON.stringify(results,null,2));
  else console.table(results.map(({version,totals,reports}) => ({ version, files:reports.length, ...totals })));
}
module.exports = report;
