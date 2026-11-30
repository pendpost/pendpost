// stdio-flush.test.mjs - a reply larger than the pipe buffer (~64 KB) must reach
// stdout whole when the client closes stdin right after its request. Node writes
// to a pipe asynchronously, so exiting straight after write() used to cut a full
// tools/list (about 270k chars) at 65,529 characters on the attach path.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const big = 'x'.repeat(300_000);
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const msg = JSON.parse(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { big } }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const stdioUrl = pathToFileURL(path.join(ROOT, 'lib', 'stdio.mjs')).href;
const child = spawn(process.execPath, ['--input-type=module', '-e',
  `const { runStdioProxy } = await import(${JSON.stringify(stdioUrl)}); runStdioProxy(${JSON.stringify(base)});`], { stdio: ['pipe', 'pipe', 'inherit'] });
let out = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (c) => { out += c; });
child.stdin.end('{"jsonrpc":"2.0","id":7,"method":"tools/list"}\n');
const timer = setTimeout(() => { child.kill('SIGKILL'); }, 20_000);
const code = await new Promise((r) => child.on('close', r));
clearTimeout(timer);
server.close();
assert.equal(code, 0, 'proxy exits 0 after stdin ends');
const reply = JSON.parse(out.trim());
assert.equal(reply.id, 7);
assert.equal(reply.result.big.length, big.length, 'the whole 300k reply reached stdout');
console.log(`[stdio-flush] OK - a ${out.length}-char reply survives stdin end on the attach path.`);
