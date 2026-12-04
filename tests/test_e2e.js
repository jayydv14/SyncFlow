const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { createApp } = require('../backend/src/server');
const { clearLogs } = require('../backend/src/services/logService');

function httpGet(baseUrl, route) {
  return new Promise((resolve, reject) => {
    http.get(new URL(route, baseUrl), (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function postJson(baseUrl, route, payload) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(payload);
    const req = http.request(
      new URL(route, baseUrl),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(raw)
        }
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      }
    );
    req.on('error', reject);
    req.write(raw);
    req.end();
  });
}

function waitSse(baseUrl, jobId) {
  return new Promise((resolve, reject) => {
    http.get(new URL(`/api/progress/${jobId}`, baseUrl), (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        const events = raw
          .split('\n\n')
          .map((b) => b.trim())
          .filter((b) => b.startsWith('data: '))
          .map((b) => JSON.parse(b.slice(6)));
        resolve(events);
      });
    }).on('error', reject);
  });
}

async function main() {
  clearLogs();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-e2e-'));
  const srcDir = path.join(tmpRoot, 'SourceFolder');
  const dstDir = path.join(tmpRoot, 'DestFolder');

  // Create multi-chunk (> 64 KB) binary payload + Unicode filename + nested empty dir
  fs.mkdirSync(path.join(srcDir, 'deep/level2/empty_dir'), { recursive: true });
  fs.mkdirSync(dstDir, { recursive: true });

  const largeBuf = crypto.randomBytes(200 * 1024); // 200 KB (> 3 x 64KB chunks)
  fs.writeFileSync(path.join(srcDir, 'deep/large_payload.bin'), largeBuf);
  fs.writeFileSync(path.join(srcDir, 'notes – हिंदी.txt'), 'Unicode path test');
  fs.writeFileSync(path.join(dstDir, 'extra_to_keep_then_delete.log'), 'orphan');

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Verify frontend static assets load cleanly
    for (const asset of ['/', '/css/styles.css', '/js/api.js', '/js/ui.js', '/js/app.js']) {
      const res = await httpGet(baseUrl, asset);
      assert.strictEqual(res.status, 200, `Frontend asset ${asset} should return 200`);
    }

    // 2. Scan via API
    const scan1 = await postJson(baseUrl, '/api/scan', { srcPath: srcDir, dstPath: dstDir });
    assert.strictEqual(scan1.status, 200);
    assert.strictEqual(scan1.body.stats.added, 2);
    assert.strictEqual(scan1.body.stats.deleted, 1);
    assert.strictEqual(scan1.body.stats.dirsToCreate, 3);

    // 3. Sync without deleting
    const sync1 = await postJson(baseUrl, '/api/sync', {
      srcPath: srcDir,
      dstPath: dstDir,
      confirmDelete: false
    });
    const evts1 = await waitSse(baseUrl, sync1.body.jobId);
    const done1 = evts1.find((e) => e.type === 'complete');
    assert.strictEqual(done1.ok, true);
    assert.strictEqual(done1.stats.copied, 2);
    assert.strictEqual(done1.stats.verified, 2);
    assert.strictEqual(done1.stats.skippedDeletes, 1);

    // Verify 200 KB binary file & Unicode file integrity in destination
    const dstLarge = fs.readFileSync(path.join(dstDir, 'deep/large_payload.bin'));
    assert.strictEqual(
      crypto.createHash('sha256').update(dstLarge).digest('hex'),
      crypto.createHash('sha256').update(largeBuf).digest('hex')
    );
    assert.strictEqual(
      fs.readFileSync(path.join(dstDir, 'notes – हिंदी.txt'), 'utf8'),
      'Unicode path test'
    );
    assert.strictEqual(fs.existsSync(path.join(dstDir, 'deep/level2/empty_dir')), true);
    assert.strictEqual(fs.existsSync(path.join(dstDir, 'extra_to_keep_then_delete.log')), true);

    // 4. Confirm delete & sync
    const sync2 = await postJson(baseUrl, '/api/sync', {
      srcPath: srcDir,
      dstPath: dstDir,
      confirmDelete: true,
      acknowledgedDeleteCount: 1
    });
    const evts2 = await waitSse(baseUrl, sync2.body.jobId);
    const done2 = evts2.find((e) => e.type === 'complete');
    assert.strictEqual(done2.ok, true);
    assert.strictEqual(done2.stats.deleted, 1);
    assert.strictEqual(fs.existsSync(path.join(dstDir, 'extra_to_keep_then_delete.log')), false);

    // 5. Final scan should report 0 pending changes
    const scanFinal = await postJson(baseUrl, '/api/scan', { srcPath: srcDir, dstPath: dstDir });
    assert.strictEqual(scanFinal.body.stats.added, 0);
    assert.strictEqual(scanFinal.body.stats.modified, 0);
    assert.strictEqual(scanFinal.body.stats.deleted, 0);
    assert.strictEqual(scanFinal.body.stats.unchanged, 2);

    console.log('End-to-End (E2E) verification PASSED across static UI, 200KB chunked SHA-256, Unicode paths, empty dirs, and confirmed deletion!');
  } finally {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    clearLogs();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
