// Read-only loopback server for the experimental panel. No customer logs.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const snippet = path.join(__dirname, '../snippet/line-bulk-paste.js');
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Private-Network','true');
  res.setHeader('Cache-Control','no-store');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.method !== 'GET') return res.writeHead(405).end();
  if (req.url === '/ping') return res.writeHead(200,{'Content-Type':'application/json'}).end('{"ok":true,"version":"ui"}');
  if (req.url !== '/snippet.js') return res.writeHead(404).end();
  fs.readFile(snippet, (err,data)=>{
    if (err) return res.writeHead(500).end();
    res.writeHead(200, {'Content-Type':'application/javascript; charset=utf-8'}).end(data);
  });
});
server.on('error', err => {
  console.error(err.code === 'EADDRINUSE' ? '体验版端口 8766 已占用，请核对服务。' : err.message);
  process.exitCode = 1;
});
server.listen(8766,'127.0.0.1',()=>console.log('LINE 体验版 http://127.0.0.1:8766/snippet.js'));

