const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { createApp } = require('../../backend/src/server');
const { clearLogs } = require('../../backend/src/services/logService');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function requestJson(baseUrl, method, route, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, baseUrl);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      url,
      {
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {}
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch (err) {
            reject(new Error(`Non-JSON response (${res.statusCode}): ${data}`));
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function readSseEvents(baseUrl, route) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, baseUrl);
    http.get(url, (res) => {
      assert.strictEqual(res.statusCode, 200, 'SSE endpoint should return 200');
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        const events = raw
          .split('\n\n')
          .map((block) => block.trim())
          .filter((block) => block.startsWith('data: '))
          .map((block) => JSON.parse(block.slice(6)));
        resolve(events);
      });
    }).on('error', reject);
  });
}

async function main() {
  clearLogs();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-p4-'));
  const srcDir = path.join(tmpRoot, 'src');
  const dstDir = path.join(tmpRoot, 'dst');
  fs.mkdirSync(path.join(srcDir, 'docs'), { recursive: true });
  fs.mkdirSync(dstDir, { recursive: true });

  const guideContent = 'SyncFlow OS guide';
  const unchangedContent = 'Same content';
  fs.writeFileSync(path.join(srcDir, 'docs/guide.txt'), guideContent);
  fs.writeFileSync(path.join(srcDir, 'keep.txt'), unchangedContent);
  fs.writeFileSync(path.join(dstDir, 'keep.txt'), unchangedContent);
  fs.writeFileSync(path.join(dstDir, 'stale.txt'), 'delete me only when confirmed');

  const srcSnapshot = {
    'docs/guide.txt': sha256(guideContent),
    'keep.txt': sha256(unchangedContent)
  };

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Backend Health/Status
    const health = await requestJson(baseUrl, 'GET', '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.body.ok, true);
    assert.strictEqual(health.body.engineAvailable, true);
    assert.strictEqual(health.body.activeJobId, null);

    // 2. Path validation security checks
    for (const unsafe of ['C:\\Windows', 'C:\\', 'C:\\Users', 'C:\\Users\\Public']) {
      if (fs.existsSync(unsafe)) {
        const blocked = await requestJson(baseUrl, 'POST', '/api/validate-paths', {
          srcPath: unsafe,
          dstPath: dstDir
        });
        assert.strictEqual(blocked.status, 400, `Unsafe path should be blocked: ${unsafe}`);
      }
    }

    const blockedNested = await requestJson(baseUrl, 'POST', '/api/validate-paths', {
      srcPath: srcDir,
      dstPath: path.join(srcDir, 'docs')
    });
    assert.strictEqual(blockedNested.status, 400);

    const validPair = await requestJson(baseUrl, 'POST', '/api/validate-paths', {
      srcPath: srcDir,
      dstPath: dstDir
    });
    assert.strictEqual(validPair.status, 200);
    assert.strictEqual(validPair.body.ok, true);

    // 3. Safe folder browser + mkdir
    const browseOk = await requestJson(
      baseUrl,
      'GET',
      `/api/browse?path=${encodeURIComponent(tmpRoot)}`
    );
    assert.strictEqual(browseOk.status, 200);
    assert.strictEqual(browseOk.body.directories.length, 2);

    const mkdirOk = await requestJson(baseUrl, 'POST', '/api/browse/mkdir', {
      parentPath: tmpRoot,
      folderName: 'extra_folder'
    });
    assert.strictEqual(mkdirOk.status, 200);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'extra_folder')), true);

    const mkdirTraversal = await requestJson(baseUrl, 'POST', '/api/browse/mkdir', {
      parentPath: tmpRoot,
      folderName: '..'
    });
    assert.strictEqual(mkdirTraversal.status, 400);

    const browseBlocked = await requestJson(
      baseUrl,
      'GET',
      `/api/browse?path=${encodeURIComponent('C:\\Windows')}`
    );
    assert.strictEqual(browseBlocked.status, 400);

    // 4. Scan diff preview
    const scanRes = await requestJson(baseUrl, 'POST', '/api/scan', {
      srcPath: srcDir,
      dstPath: dstDir
    });
    assert.strictEqual(scanRes.status, 200);
    assert.strictEqual(scanRes.body.stats.added, 1);
    assert.strictEqual(scanRes.body.stats.unchanged, 1);
    assert.strictEqual(scanRes.body.stats.deleted, 1);

    // 5. Sync WITHOUT delete confirmation + simultaneous conflict test
    const syncSafe = await requestJson(baseUrl, 'POST', '/api/sync', {
      srcPath: srcDir,
      dstPath: dstDir,
      confirmDelete: false
    });
    assert.strictEqual(syncSafe.status, 202);

    // Immediately fire a second sync request -> must be rejected with 409 Conflict
    const syncConflict = await requestJson(baseUrl, 'POST', '/api/sync', {
      srcPath: srcDir,
      dstPath: dstDir,
      confirmDelete: false
    });
    assert.strictEqual(syncConflict.status, 409, 'Concurrent sync job must be blocked with 409');

    const safeEvents = await readSseEvents(baseUrl, `/api/progress/${syncSafe.body.jobId}`);
    assert(safeEvents.some((e) => e.type === 'start'), 'SSE must emit start event');
    assert(
      safeEvents.some((e) => e.type === 'progress' && e.status === 'VERIFIED'),
      'SSE must emit VERIFIED progress event'
    );
    const safeComplete = safeEvents.find((e) => e.type === 'complete');
    assert(safeComplete && safeComplete.ok === true);
    assert.strictEqual(safeComplete.stats.copied, 1);
    assert.strictEqual(safeComplete.stats.skippedDeletes, 1);
    assert.strictEqual(fs.existsSync(path.join(dstDir, 'stale.txt')), true);

    // 6. Sync with confirmDelete=true missing acknowledgedDeleteCount must be rejected
    const missingAck = await requestJson(baseUrl, 'POST', '/api/sync', {
      srcPath: srcDir,
      dstPath: dstDir,
      confirmDelete: true
    });
    assert.strictEqual(missingAck.status, 400);

    // 7. Sync WITH delete confirmation
    const syncDel = await requestJson(baseUrl, 'POST', '/api/sync', {
      srcPath: srcDir,
      dstPath: dstDir,
      confirmDelete: true,
      acknowledgedDeleteCount: 1
    });
    assert.strictEqual(syncDel.status, 202);
    const delEvents = await readSseEvents(baseUrl, `/api/progress/${syncDel.body.jobId}`);
    const delComplete = delEvents.find((e) => e.type === 'complete');
    assert(delComplete && delComplete.ok === true);
    assert.strictEqual(delComplete.stats.deleted, 1);
    assert.strictEqual(fs.existsSync(path.join(dstDir, 'stale.txt')), false);

    // 8. Verify source folder was NOT modified by backend or engine
    assert.strictEqual(sha256(fs.readFileSync(path.join(srcDir, 'docs/guide.txt'))), srcSnapshot['docs/guide.txt']);
    assert.strictEqual(sha256(fs.readFileSync(path.join(srcDir, 'keep.txt'))), srcSnapshot['keep.txt']);

    // 9. Missing SSE job returns 404
    const missingJob = await requestJson(baseUrl, 'GET', '/api/progress/nonexistent-job');
    assert.strictEqual(missingJob.status, 404);

    // 10. Process spawn error handling (invalid engine path)
    process.env.SYNCFLOW_ENGINE_PATH = path.join(tmpRoot, 'missing_engine.exe');
    const missingEngineScan = await requestJson(baseUrl, 'POST', '/api/scan', {
      srcPath: srcDir,
      dstPath: dstDir
    });
    assert.strictEqual(missingEngineScan.status, 500);
    delete process.env.SYNCFLOW_ENGINE_PATH;

    // 11. Activity logs GET & DELETE
    const logsRes = await requestJson(baseUrl, 'GET', '/api/logs');
    assert.strictEqual(logsRes.status, 200);
    assert(logsRes.body.logs.length >= 3, 'Should have SCAN and SYNC log entries');

    const delLogsRes = await requestJson(baseUrl, 'DELETE', '/api/logs');
    assert.strictEqual(delLogsRes.status, 200);
    const logsAfterClear = await requestJson(baseUrl, 'GET', '/api/logs');
    assert.strictEqual(logsAfterClear.body.logs.length, 0);

    console.log('Phase 4 backend integration & security tests PASSED! Log entries verified:', logsRes.body.logs.length);
  } finally {
    delete process.env.SYNCFLOW_ENGINE_PATH;
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    clearLogs();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
