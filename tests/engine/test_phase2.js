const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ENGINE = path.resolve(__dirname, '../../engine/build/syncflow_engine.exe');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-p2-'));
const srcDir = path.join(tmpRoot, 'src');
const dstDir = path.join(tmpRoot, 'dst');

function nodeSha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

try {
  fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(dstDir, 'sub'), { recursive: true });

  // 1. Empty file + binary file SHA-256 verification against Node crypto
  const emptyFile = path.join(srcDir, 'empty.bin');
  const binData = Buffer.from([0x00, 0xff, 0x10, 0x20, 0x30, 0xde, 0xad, 0xbe, 0xef]);
  const binFile = path.join(srcDir, 'added.bin');
  fs.writeFileSync(emptyFile, Buffer.alloc(0));
  fs.writeFileSync(binFile, binData);

  const hashEmpty = JSON.parse(execFileSync(ENGINE, ['hash', emptyFile], { encoding: 'utf8' }));
  assert.strictEqual(hashEmpty.sha256, nodeSha256(Buffer.alloc(0)), 'Empty file SHA-256 mismatch');

  const hashBin = JSON.parse(execFileSync(ENGINE, ['hash', binFile], { encoding: 'utf8' }));
  assert.strictEqual(hashBin.sha256, nodeSha256(binData), 'Binary file SHA-256 mismatch');

  // 2. Unchanged file (identical contents)
  fs.writeFileSync(path.join(dstDir, 'empty.bin'), Buffer.alloc(0));

  // 3. Same-size modified file ("AAAA" vs "BBBB") — proves SHA-256 catches silent byte edits
  fs.writeFileSync(path.join(srcDir, 'sub/config.txt'), 'AAAA');
  fs.writeFileSync(path.join(dstDir, 'sub/config.txt'), 'BBBB');

  // 4. Destination-only file -> should be classified as DELETED
  fs.writeFileSync(path.join(dstDir, 'old.txt'), 'legacy');

  const scanRes = JSON.parse(execFileSync(ENGINE, ['scan', '--src', srcDir, '--dst', dstDir], { encoding: 'utf8' }));
  assert.strictEqual(scanRes.ok, true);
  assert.strictEqual(scanRes.stats.added, 1);
  assert.strictEqual(scanRes.stats.modified, 1);
  assert.strictEqual(scanRes.stats.deleted, 1);
  assert.strictEqual(scanRes.stats.unchanged, 1);

  const byPath = Object.fromEntries(scanRes.items.map((i) => [i.relativePath, i]));
  assert.strictEqual(byPath['added.bin'].action, 'ADDED');
  assert.strictEqual(byPath['sub/config.txt'].action, 'MODIFIED');
  assert.strictEqual(byPath['empty.bin'].action, 'UNCHANGED');
  assert.strictEqual(byPath['old.txt'].action, 'DELETED');

  // 5. Nested src/dst check
  let nestedBlocked = false;
  try {
    execFileSync(ENGINE, ['scan', '--src', srcDir, '--dst', path.join(srcDir, 'sub')], { encoding: 'utf8' });
  } catch (err) {
    nestedBlocked = JSON.parse(err.stdout || '{}').ok === false;
  }
  assert.strictEqual(nestedBlocked, true, 'Nested src/dst must be rejected');

  console.log('Phase 2 SHA-256 & diff analyzer tests PASSED:', scanRes.stats);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
