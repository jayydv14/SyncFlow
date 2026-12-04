const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { appendLog } = require('./logService');

const DEFAULT_ENGINE_PATH = path.resolve(
  __dirname,
  '../../../engine/build/syncflow_engine.exe'
);

const jobs = new Map();

function getEnginePath() {
  return process.env.SYNCFLOW_ENGINE_PATH || DEFAULT_ENGINE_PATH;
}

function isEngineAvailable() {
  try {
    return fs.existsSync(getEnginePath()) && fs.statSync(getEnginePath()).isFile();
  } catch {
    return false;
  }
}

function getActiveSyncJob() {
  for (const job of jobs.values()) {
    if (job.status === 'running') {
      return job;
    }
  }
  return null;
}

function runScan(srcRoot, dstRoot) {
  return new Promise((resolve, reject) => {
    const enginePath = getEnginePath();
    const child = spawn(enginePath, ['scan', '--src', srcRoot, '--dst', dstRoot], {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdoutText = '';
    let stderrText = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutText += chunk;
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrText += chunk;
    });

    child.on('error', (err) => {
      reject(new Error(`Failed to launch C++ engine: ${err.message}`));
    });

    child.on('close', (code) => {
      const trimmed = stdoutText.trim();
      if (trimmed) {
        try {
          const parsed = JSON.parse(trimmed);
          if (!parsed.ok) {
            const err = new Error(parsed.error || 'Engine scan failed.');
            err.statusCode = 400;
            return reject(err);
          }
          if (code !== 0) {
            return reject(new Error(`Engine scan exited with code ${code}.`));
          }
          return resolve(parsed);
        } catch (parseErr) {
          return reject(new Error(`Invalid scan JSON from engine: ${parseErr.message}`));
        }
      }

      if (code !== 0) {
        return reject(new Error(stderrText.trim() || `Engine scan exited with code ${code}.`));
      }
      return reject(new Error('Empty response from sync engine.'));
    });
  });
}

function startSyncJob({ srcRoot, dstRoot, confirmDelete }) {
  const activeJob = getActiveSyncJob();
  if (activeJob) {
    const conflictErr = new Error(
      `Another synchronization job (${activeJob.id}) is already running.`
    );
    conflictErr.statusCode = 409;
    throw conflictErr;
  }

  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const emitter = new EventEmitter();

  const job = {
    id: jobId,
    srcRoot,
    dstRoot,
    confirmDelete: Boolean(confirmDelete),
    status: 'running',
    events: [],
    summary: null,
    error: null,
    emitter
  };
  jobs.set(jobId, job);

  const args = ['sync', '--src', srcRoot, '--dst', dstRoot];
  if (confirmDelete === true) {
    args.push('--confirm-delete');
  }

  const child = spawn(getEnginePath(), args, {
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdoutBuffer = '';
  let stderrText = '';

  const pushEvent = (evt) => {
    job.events.push(evt);
    emitter.emit('event', evt);
  };

  const processLine = (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const evt = JSON.parse(trimmed);
      pushEvent(evt);
      if (evt.type === 'complete') {
        job.summary = evt;
        job.status = evt.ok ? 'completed' : 'completed_with_errors';
      } else if (evt.type === 'error') {
        job.error = evt.error;
        job.status = 'failed';
      }
    } catch {
      // Ignore malformed non-JSON lines from engine stdout
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      processLine(line);
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrText += chunk;
  });

  child.on('error', (err) => {
    const evt = { type: 'error', error: `Failed to launch engine: ${err.message}` };
    job.status = 'failed';
    job.error = evt.error;
    pushEvent(evt);
    appendLog({
      type: 'SYNC_ERROR',
      srcRoot,
      dstRoot,
      confirmDelete: Boolean(confirmDelete),
      message: evt.error
    });
    emitter.emit('done');
  });

  child.on('close', (code) => {
    if (stdoutBuffer.trim()) {
      processLine(stdoutBuffer);
      stdoutBuffer = '';
    }

    if (!job.summary && job.status === 'running') {
      const msg = stderrText.trim() || `Engine exited unexpectedly with code ${code}`;
      job.status = 'failed';
      job.error = msg;
      pushEvent({ type: 'error', error: msg });
    } else if (code !== 0 && job.status === 'running') {
      job.status = 'failed';
      job.error = `Engine exited with code ${code}`;
      pushEvent({ type: 'error', error: job.error });
    }

    appendLog({
      type: job.status === 'failed' ? 'SYNC_ERROR' : 'SYNC',
      srcRoot,
      dstRoot,
      confirmDelete: Boolean(confirmDelete),
      status: job.status,
      stats: job.summary ? job.summary.stats : null,
      errors: job.summary ? job.summary.errors : (job.error ? [job.error] : [])
    });

    emitter.emit('done');

    setTimeout(() => {
      jobs.delete(jobId);
    }, 10 * 60 * 1000).unref();
  });

  return job;
}

function getJob(jobId) {
  return jobs.get(jobId) || null;
}

module.exports = {
  getEnginePath,
  isEngineAvailable,
  getActiveSyncJob,
  runScan,
  startSyncJob,
  getJob
};
