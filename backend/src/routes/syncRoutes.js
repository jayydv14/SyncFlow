const express = require('express');
const {
  validateSyncPair,
  listSafeDirectory,
  createSafeDirectory
} = require('../services/pathValidator');
const {
  isEngineAvailable,
  getActiveSyncJob,
  runScan,
  startSyncJob,
  getJob
} = require('../services/engineRunner');
const { appendLog, getLogs, clearLogs } = require('../services/logService');

const router = express.Router();

router.get('/health', (_req, res) => {
  const activeJob = getActiveSyncJob();
  res.json({
    ok: true,
    service: 'SyncFlow Backend',
    engineAvailable: isEngineAvailable(),
    activeJobId: activeJob ? activeJob.id : null,
    timestamp: new Date().toISOString()
  });
});

router.post('/validate-paths', (req, res) => {
  const { srcPath, dstPath } = req.body || {};
  const result = validateSyncPair(srcPath, dstPath);
  if (!result.ok) {
    return res.status(400).json({ ok: false, error: result.error });
  }
  return res.json({
    ok: true,
    srcCanonical: result.srcCanonical,
    dstCanonical: result.dstCanonical
  });
});

router.get('/browse', (req, res) => {
  const requested = typeof req.query.path === 'string' ? req.query.path : '';
  const result = listSafeDirectory(requested);
  if (!result.ok) {
    return res.status(400).json({ ok: false, error: result.error });
  }
  return res.json(result);
});

router.post('/browse/mkdir', (req, res) => {
  const { parentPath, folderName } = req.body || {};
  const result = createSafeDirectory(parentPath, folderName);
  if (!result.ok) {
    return res.status(400).json({ ok: false, error: result.error });
  }
  return res.json(result);
});

router.post('/scan', async (req, res, next) => {
  try {
    const { srcPath, dstPath } = req.body || {};
    const pair = validateSyncPair(srcPath, dstPath);
    if (!pair.ok) {
      return res.status(400).json({ ok: false, error: pair.error });
    }

    const plan = await runScan(pair.srcCanonical, pair.dstCanonical);

    appendLog({
      type: 'SCAN',
      srcRoot: plan.srcRoot,
      dstRoot: plan.dstRoot,
      status: 'completed',
      stats: plan.stats
    });

    return res.json(plan);
  } catch (err) {
    return next(err);
  }
});

router.post('/sync', (req, res, next) => {
  try {
    const { srcPath, dstPath, confirmDelete, acknowledgedDeleteCount } = req.body || {};
    const pair = validateSyncPair(srcPath, dstPath);
    if (!pair.ok) {
      return res.status(400).json({ ok: false, error: pair.error });
    }

    // Enforce explicit boolean confirmation for destructive deletions
    const safeConfirmDelete = confirmDelete === true;
    if (safeConfirmDelete && typeof acknowledgedDeleteCount !== 'number') {
      return res.status(400).json({
        ok: false,
        error: 'Deletion confirmation requires acknowledgedDeleteCount from the preview.'
      });
    }

    const job = startSyncJob({
      srcRoot: pair.srcCanonical,
      dstRoot: pair.dstCanonical,
      confirmDelete: safeConfirmDelete
    });

    return res.status(202).json({
      ok: true,
      jobId: job.id,
      confirmDelete: job.confirmDelete
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/progress/:jobId', (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) {
    return res.status(404).json({ ok: false, error: 'Sync job not found.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendSse = (evt) => {
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
  };

  // Replay buffered events so fast syncs are never missed
  for (const evt of job.events) {
    sendSse(evt);
  }

  if (job.status !== 'running') {
    res.end();
    return undefined;
  }

  const onEvent = (evt) => sendSse(evt);
  const onDone = () => {
    cleanup();
    res.end();
  };

  const cleanup = () => {
    job.emitter.off('event', onEvent);
    job.emitter.off('done', onDone);
  };

  job.emitter.on('event', onEvent);
  job.emitter.on('done', onDone);
  req.on('close', cleanup);
  return undefined;
});

router.get('/logs', (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : 50;
  res.json({ ok: true, logs: getLogs(limit) });
});

router.delete('/logs', (_req, res) => {
  clearLogs();
  res.json({ ok: true });
});

module.exports = router;
