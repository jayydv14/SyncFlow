const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ENGINE = path.resolve(__dirname, '../../engine/build/syncflow_engine.exe');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-p1-'));

try {
  // Create nested folder structure including an empty folder
  fs.mkdirSync(path.join(tmpRoot, 'docs/notes'), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, 'empty_folder'), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, 'readme.txt'), 'Hello SyncFlow!');
  fs.writeFileSync(path.join(tmpRoot, 'docs/notes/os.md'), '# OS Mini Project\n');

  const out = execFileSync(ENGINE, ['scan-dir', tmpRoot], { encoding: 'utf8' });
  const parsed = JSON.parse(out);

  assert.strictEqual(parsed.ok, true, 'Scan should succeed');
  assert.strictEqual(parsed.fileCount, 2, 'Should detect exactly 2 files');
  assert.strictEqual(parsed.dirCount, 3, 'Should detect docs, docs/notes, empty_folder');
  assert.deepStrictEqual(
    parsed.files.map((f) => f.relativePath),
    ['docs/notes/os.md', 'readme.txt']
  );
  assert.strictEqual(parsed.totalBytes, Buffer.byteLength('Hello SyncFlow!') + Buffer.byteLength('# OS Mini Project\n'));

  // Verify protected system path is blocked
  let blockedOk = false;
  try {
    execFileSync(ENGINE, ['scan-dir', 'C:\\Windows'], { encoding: 'utf8' });
  } catch (err) {
    const errJson = JSON.parse(err.stdout || '{}');
    assert.strictEqual(errJson.ok, false);
    blockedOk = true;
  }
  assert.strictEqual(blockedOk, true, 'Protected system path C:\\Windows should be blocked');

  console.log('Phase 1 scanner tests PASSED:', {
    fileCount: parsed.fileCount,
    dirCount: parsed.dirCount,
    totalBytes: parsed.totalBytes
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
