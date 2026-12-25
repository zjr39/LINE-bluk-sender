// Package only the experimental files. Never copy runtime data.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'portable');
for (const file of ['离线体验.html','start-server.cmd','snippet/line-bulk-paste.js','server/server.js',
  'docs/安裝說明.html','docs/使用說明.md']) {
  const dest = path.join(output, file.replace(/^docs\//,''));
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  const src = path.join(root,file);
  if (file.endsWith('安裝說明.html')) {
    fs.writeFileSync(dest,fs.readFileSync(src,'utf8').replace('../离线体验.html','离线体验.html'));
  } else fs.copyFileSync(src,dest);
}
console.log('已生成体验版',output);
