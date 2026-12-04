// API client for SyncFlow backend endpoints (reuses existing REST & SSE contracts)

async function requestJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data;
}

window.SyncFlowApi = {
  checkHealth() {
    return requestJson('/api/health');
  },

  validatePaths(srcPath, dstPath) {
    return requestJson('/api/validate-paths', {
      method: 'POST',
      body: JSON.stringify({ srcPath, dstPath })
    });
  },

  browseDirectory(dirPath = '') {
    const query = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
    return requestJson(`/api/browse${query}`);
  },

  createFolder(parentPath, folderName) {
    return requestJson('/api/browse/mkdir', {
      method: 'POST',
      body: JSON.stringify({ parentPath, folderName })
    });
  },

  scanDirectories(srcPath, dstPath) {
    return requestJson('/api/scan', {
      method: 'POST',
      body: JSON.stringify({ srcPath, dstPath })
    });
  },

  startSync({ srcPath, dstPath, confirmDelete, acknowledgedDeleteCount }) {
    return requestJson('/api/sync', {
      method: 'POST',
      body: JSON.stringify({
        srcPath,
        dstPath,
        confirmDelete: Boolean(confirmDelete),
        acknowledgedDeleteCount
      })
    });
  },

  subscribeProgress(jobId, onEvent, onError) {
    const source = new EventSource(`/api/progress/${encodeURIComponent(jobId)}`);
    let closed = false;

    const closeStream = () => {
      if (!closed) {
        closed = true;
        source.close();
      }
    };

    source.onmessage = (msg) => {
      try {
        const evt = JSON.parse(msg.data);
        onEvent(evt);
        if (evt.type === 'complete' || evt.type === 'error') {
          closeStream();
        }
      } catch (err) {
        closeStream();
        if (onError) onError(err);
      }
    };

    source.onerror = () => {
      closeStream();
    };

    return closeStream;
  },

  getLogs() {
    return requestJson('/api/logs');
  },

  clearLogs() {
    return requestJson('/api/logs', { method: 'DELETE' });
  }
};
