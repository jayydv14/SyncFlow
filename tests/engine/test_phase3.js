const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ENGINE = path.resolve(__dirname, '../../engine/build/syncflow_engine.exe');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-p3-'));
const srcDir = path.join(tmpRoot, 'src');
const dstDir = path.join(tmpRoot, 'dst');

function parseNdjson(raw) {
  return raw
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

try {
  fs.mkdirSync(path.join(srcDir, 'nested/empty_sub'), { recursive: true });
  fs.mkdirSync(path.join(dstDir, 'nested'), { recursive: true });
  fs.mkdirSync(path.join(dstDir, 'stale_dir'), { recursive: true });

  fs.writeFileSync(path.join(srcDir, 'new_file.txt'), 'brand new content');
  fs.writeFileSync(path.join(srcDir, 'nested/update.bin'), Buffer.from([1, 2, 3, 4, 5]));
  fs.writeFileSync(path.join(dstDir, 'nested/update.bin'), Buffer.from([9, 9, 9, 9, 9]));
  fs.writeFileSync(path.join(dstDir, 'stale_dir/orphan.txt'), 'do not delete without confirm');

  // 1. Sync WITHOUT --confirm-delete: must copy/update + verify, and MUST NOT delete orphan.txt
  const outSafe = execFileSync(ENGINE, ['sync', '--src', srcDir, '--dst', dstDir], { encoding: 'utf8' });
  const eventsSafe = parseNdjson(outSafe);
  const completeSafe = eventsSafe.find((e) => e.type === 'complete');

  assert(completeSafe && completeSafe.ok === true, 'Safe sync should complete ok');
  assert.strictEqual(completeSafe.stats.copied, 1);
  assert.strictEqual(completeSafe.stats.updated, 1);
  assert.strictEqual(completeSafe.stats.verified, 2);
  assert.strictEqual(completeSafe.stats.deleted, 0);
  assert.strictEqual(completeSafe.stats.skippedDeletes, 1);

  assert.strictEqual(fs.existsSync(path.join(dstDir, 'stale_dir/orphan.txt')), true, 'Orphan must survive without --confirm-delete');
  assert.strictEqual(fs.existsSync(path.join(dstDir, 'nested/empty_sub')), true, 'Empty dir from src must be created');
  assert.strictEqual(fs.readFileSync(path.join(dstDir, 'new_file.txt'), 'utf8'), 'brand new content');

  const expectedHash = crypto.createHash('sha256').update(Buffer.from([1, 2, 3, 4, 5])).digest('hex');
  const actualDstHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(dstDir, 'nested/update.bin'))).digest('hex');
  assert.strictEqual(actualDstHash, expectedHash, 'Destination updated file must match SHA-256');

  // 2. Sync WITH --confirm-delete: must delete orphan.txt and clean up empty stale_dir
  const outDel = execFileSync(ENGINE, ['sync', '--src', srcDir, '--dst', dstDir, '--confirm-delete'], { encoding: 'utf8' });
  const eventsDel = parseNdjson(outDel);
  const completeDel = eventsDel.find((e) => e.type === 'complete');

  assert(completeDel && completeDel.ok === true);
  assert.strictEqual(completeDel.stats.deleted, 1);
  assert.strictEqual(completeDel.stats.unchanged, 2);
  assert.strictEqual(fs.existsSync(path.join(dstDir, 'stale_dir/orphan.txt')), false, 'Orphan must be deleted after --confirm-delete');
  assert.strictEqual(fs.existsSync(path.join(dstDir, 'stale_dir')), false, 'Empty stale_dir should be cleaned up');

  console.log('Phase 3 synchronizer & safety gate tests PASSED:', {
    safeRun: completeSafe.stats,
    confirmedDeleteRun: completeDel.stats
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
