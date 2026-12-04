const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ENGINE = path.resolve(__dirname, '../../engine/build/syncflow_engine.exe');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'syncflow-sync-full-'));
const srcDir = path.join(tmpRoot, 'source');
const dstDir = path.join(tmpRoot, 'destination');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function parseNdjson(raw) {
  return raw
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

try {
  // Setup Source & Destination covering:
  // - ADDED file (root + deep missing nested directory + empty nested directory)
  // - MODIFIED file (different content & same-size content)
  // - UNCHANGED file (identical content)
  // - DELETED file (present only in destination)
  fs.mkdirSync(path.join(srcDir, 'a/b/c'), { recursive: true });
  fs.mkdirSync(path.join(srcDir, 'empty_sub/inner_empty'), { recursive: true });
  fs.mkdirSync(path.join(dstDir, 'old_folder'), { recursive: true });

  const unchangedContent = 'This file stays untouched in both folders.';
  const addedRootContent = 'New root file content';
  const addedNestedContent = 'Deeply nested added file';
  const modifiedSrcContent = 'NEW_CONTENT_1234';
  const modifiedDstContent = 'OLD_CONTENT_0000'; // same 16-byte length!
  const orphanContent = 'Destination-only file requiring explicit confirm';

  fs.writeFileSync(path.join(srcDir, 'unchanged.txt'), unchangedContent);
  fs.writeFileSync(path.join(dstDir, 'unchanged.txt'), unchangedContent);

  fs.writeFileSync(path.join(srcDir, 'added.txt'), addedRootContent);
  fs.writeFileSync(path.join(srcDir, 'a/b/c/deep.txt'), addedNestedContent);

  fs.writeFileSync(path.join(srcDir, 'modified.txt'), modifiedSrcContent);
  fs.writeFileSync(path.join(dstDir, 'modified.txt'), modifiedDstContent);

  fs.writeFileSync(path.join(dstDir, 'old_folder/orphan.txt'), orphanContent);

  // Snapshot source hashes to confirm source is 100% preserved
  const srcSnapshotBefore = {
    'unchanged.txt': sha256(fs.readFileSync(path.join(srcDir, 'unchanged.txt'))),
    'added.txt': sha256(fs.readFileSync(path.join(srcDir, 'added.txt'))),
    'a/b/c/deep.txt': sha256(fs.readFileSync(path.join(srcDir, 'a/b/c/deep.txt'))),
    'modified.txt': sha256(fs.readFileSync(path.join(srcDir, 'modified.txt')))
  };

  // 1. Deletion preview via scan
  const preview = JSON.parse(execFileSync(ENGINE, ['scan', '--src', srcDir, '--dst', dstDir], { encoding: 'utf8' }));
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.stats.added, 2);
  assert.strictEqual(preview.stats.modified, 1);
  assert.strictEqual(preview.stats.deleted, 1);
  assert.strictEqual(preview.stats.unchanged, 1);

  // 2. Sync WITHOUT --confirm-delete (must copy added, update modified, create missing dirs, and NOT delete orphan)
  const safeOut = execFileSync(ENGINE, ['sync', '--src', srcDir, '--dst', dstDir], { encoding: 'utf8' });
  const safeEvents = parseNdjson(safeOut);
  const safeStart = safeEvents.find((e) => e.type === 'start');
  const safeComplete = safeEvents.find((e) => e.type === 'complete');

  assert.strictEqual(safeStart.pendingDeletes, 1);
  assert.strictEqual(safeStart.confirmDelete, false);
  assert.strictEqual(safeComplete.ok, true);
  assert.strictEqual(safeComplete.stats.copied, 2);
  assert.strictEqual(safeComplete.stats.updated, 1);
  assert.strictEqual(safeComplete.stats.unchanged, 1);
  assert.strictEqual(safeComplete.stats.verified, 3);
  assert.strictEqual(safeComplete.stats.deleted, 0);
  assert.strictEqual(safeComplete.stats.skippedDeletes, 1);
  assert.strictEqual(safeComplete.stats.failed, 0);

  // Verify destination contents and missing nested dirs after safe sync
  assert.strictEqual(sha256(fs.readFileSync(path.join(dstDir, 'added.txt'))), srcSnapshotBefore['added.txt']);
  assert.strictEqual(sha256(fs.readFileSync(path.join(dstDir, 'a/b/c/deep.txt'))), srcSnapshotBefore['a/b/c/deep.txt']);
  assert.strictEqual(sha256(fs.readFileSync(path.join(dstDir, 'modified.txt'))), srcSnapshotBefore['modified.txt']);
  assert.strictEqual(sha256(fs.readFileSync(path.join(dstDir, 'unchanged.txt'))), srcSnapshotBefore['unchanged.txt']);
  assert.strictEqual(fs.existsSync(path.join(dstDir, 'empty_sub/inner_empty')), true);
  assert.strictEqual(fs.existsSync(path.join(dstDir, 'old_folder/orphan.txt')), true, 'Orphan file must remain until confirmed');

  // 3. Sync WITH --confirm-delete (now orphan.txt and empty old_folder must be deleted)
  const confirmOut = execFileSync(ENGINE, ['sync', '--src', srcDir, '--dst', dstDir, '--confirm-delete'], { encoding: 'utf8' });
  const confirmEvents = parseNdjson(confirmOut);
  const confirmComplete = confirmEvents.find((e) => e.type === 'complete');

  assert.strictEqual(confirmComplete.ok, true);
  assert.strictEqual(confirmComplete.stats.deleted, 1);
  assert.strictEqual(confirmComplete.stats.unchanged, 4);
  assert.strictEqual(fs.existsSync(path.join(dstDir, 'old_folder/orphan.txt')), false);
  assert.strictEqual(fs.existsSync(path.join(dstDir, 'old_folder')), false);

  // 4. Verify source folder was completely preserved
  for (const [rel, expectedDigest] of Object.entries(srcSnapshotBefore)) {
    const actualDigest = sha256(fs.readFileSync(path.join(srcDir, rel)));
    assert.strictEqual(actualDigest, expectedDigest, `Source file altered: ${rel}`);
  }

  // 5. Verify error reporting on invalid/nonexistent source directory
  let errorReported = false;
  try {
    execFileSync(ENGINE, ['sync', '--src', path.join(tmpRoot, 'does_not_exist'), '--dst', dstDir], { encoding: 'utf8' });
  } catch (err) {
    const errEvents = parseNdjson(err.stdout || '');
    const errEvt = errEvents.find((e) => e.type === 'error');
    assert(errEvt && typeof errEvt.error === 'string' && errEvt.error.length > 0);
    errorReported = true;
  }
  assert.strictEqual(errorReported, true, 'Invalid source path should emit clear error JSON');

  console.log('Comprehensive synchronization tests PASSED!', {
    safeSyncStats: safeComplete.stats,
    confirmedDeleteStats: confirmComplete.stats
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
