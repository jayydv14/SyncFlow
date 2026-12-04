// UI rendering helpers for SyncFlow dashboard

(function () {
  const liveCounters = {
    copied: 0,
    updated: 0,
    skipped: 0,
    deleted: 0,
    verified: 0,
    failed: 0
  };

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const idx = Math.min(Math.floor(Math.log(num) / Math.log(1024)), units.length - 1);
    const value = num / Math.pow(1024, idx);
    return `${value.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
  }

  function shortHash(hash) {
    if (!hash) return '—';
    return `${hash.slice(0, 12)}...${hash.slice(-6)}`;
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderSyncCounters() {
    document.getElementById('cntCopied').textContent = liveCounters.copied;
    document.getElementById('cntUpdated').textContent = liveCounters.updated;
    document.getElementById('cntSkipped').textContent = liveCounters.skipped;
    document.getElementById('cntDeleted').textContent = liveCounters.deleted;
    document.getElementById('cntVerified').textContent = liveCounters.verified;
    document.getElementById('cntFailed').textContent = liveCounters.failed;
  }

  window.SyncFlowUI = {
    formatBytes,
    escapeHtml,

    setHealth(online, healthData = null) {
      const backendPill = document.getElementById('backendStatusPill');
      const enginePill = document.getElementById('engineStatusPill');
      const mobileBadge = document.getElementById('mobileHealthBadge');

      if (!online) {
        backendPill.textContent = 'Offline';
        backendPill.className = 'pill pill-err';
        enginePill.textContent = 'Unavailable';
        enginePill.className = 'pill pill-err';
        mobileBadge.textContent = 'Offline';
        mobileBadge.className = 'pill pill-err';
        return;
      }

      backendPill.textContent = 'Connected';
      backendPill.className = 'pill pill-ok';

      const engineOk = Boolean(healthData && healthData.engineAvailable);
      enginePill.textContent = engineOk ? 'Ready' : 'Missing';
      enginePill.className = `pill ${engineOk ? 'pill-ok' : 'pill-err'}`;

      mobileBadge.textContent = engineOk ? 'Online' : 'Engine Missing';
      mobileBadge.className = `pill ${engineOk ? 'pill-ok' : 'pill-err'}`;
    },

    setPathInfo({ srcText = '', dstText = '', valid = false }) {
      const srcEl = document.getElementById('srcInfoBox');
      const dstEl = document.getElementById('dstInfoBox');
      srcEl.textContent = srcText || 'Not selected yet';
      dstEl.textContent = dstText || 'Not selected yet';
      srcEl.className = `path-info ${valid ? 'valid' : 'muted'}`;
      dstEl.className = `path-info ${valid ? 'valid' : 'muted'}`;
    },

    showBanner(message, isError = false) {
      const el = document.getElementById('validationBanner');
      el.textContent = message;
      el.className = `banner ${isError ? 'banner-error' : 'banner-ok'}`;
    },

    hideBanner() {
      const el = document.getElementById('validationBanner');
      el.className = 'banner hidden';
    },

    updateStats(stats) {
      document.getElementById('statTotal').textContent = stats.totalFiles ?? 0;
      document.getElementById('statAdded').textContent = stats.added ?? 0;
      document.getElementById('statModified').textContent = stats.modified ?? 0;
      document.getElementById('statDeleted').textContent = stats.deleted ?? 0;
      document.getElementById('statUnchanged').textContent = stats.unchanged ?? 0;
      document.getElementById('statBytes').textContent = formatBytes(stats.bytesToTransfer ?? 0);
    },

    renderDiffTable(items, filterAction, searchTerm) {
      const tbody = document.getElementById('diffTableBody');
      const term = (searchTerm || '').trim().toLowerCase();

      const filtered = (items || []).filter((item) => {
        const matchesAction = filterAction === 'ALL' || item.action === filterAction;
        const matchesText = !term || item.relativePath.toLowerCase().includes(term);
        return matchesAction && matchesText;
      });

      if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-state">No matching files for this filter.</td></tr>';
        return;
      }

      tbody.innerHTML = filtered
        .map((item) => {
          const sizeVal = item.action === 'DELETED' ? item.dstSize : item.srcSize;
          const hashVal = item.action === 'DELETED' ? item.dstHash : (item.srcHash || item.dstHash);
          return `
            <tr>
              <td><span class="badge badge-${escapeHtml(item.action)}">${escapeHtml(item.action)}</span></td>
              <td class="mono">${escapeHtml(item.relativePath)}</td>
              <td>${formatBytes(sizeVal)}</td>
              <td class="mono" title="${escapeHtml(hashVal || '')}">${escapeHtml(shortHash(hashVal))}</td>
            </tr>
          `;
        })
        .join('');
    },

    resetProgress() {
      Object.keys(liveCounters).forEach((k) => { liveCounters[k] = 0; });
      renderSyncCounters();

      document.getElementById('progressStatusText').textContent = 'Starting C++17 sync engine...';
      document.getElementById('progressPercent').textContent = '0%';
      document.getElementById('progressBarFill').style.width = '0%';
      document.getElementById('progressFeed').innerHTML = '';
    },

    applyProgressEvent(evt) {
      const statusEl = document.getElementById('progressStatusText');
      const pctEl = document.getElementById('progressPercent');
      const barEl = document.getElementById('progressBarFill');
      const feedEl = document.getElementById('progressFeed');

      if (evt.type === 'start') {
        statusEl.textContent = `Processing ${evt.totalOperations} operation(s)...`;
        if (evt.totalOperations === 0) {
          pctEl.textContent = '100%';
          barEl.style.width = '100%';
        }
      } else if (evt.type === 'progress') {
        pctEl.textContent = `${evt.percent}%`;
        barEl.style.width = `${evt.percent}%`;
        statusEl.textContent = `[${evt.completed}/${evt.total}] ${evt.operation}: ${evt.relativePath}`;

        if (evt.status === 'FAILED') {
          liveCounters.failed += 1;
        } else if (evt.operation === 'COPY') {
          liveCounters.copied += 1;
          if (evt.status === 'VERIFIED') liveCounters.verified += 1;
        } else if (evt.operation === 'UPDATE') {
          liveCounters.updated += 1;
          if (evt.status === 'VERIFIED') liveCounters.verified += 1;
        } else if (evt.operation === 'DELETE') {
          liveCounters.deleted += 1;
        } else if (evt.operation === 'SKIP_DELETE') {
          liveCounters.skipped += 1;
        }
        renderSyncCounters();

        const row = document.createElement('div');
        row.className = 'feed-row';
        row.innerHTML = `
          <div>
            <span class="badge badge-${escapeHtml(evt.status)}">${escapeHtml(evt.status)}</span>
            <span class="feed-path">${escapeHtml(evt.relativePath)}</span>
          </div>
          <span class="mono muted" title="${escapeHtml(evt.sha256 || '')}">${escapeHtml(evt.message)}</span>
        `;
        feedEl.prepend(row);
      } else if (evt.type === 'complete') {
        pctEl.textContent = '100%';
        barEl.style.width = '100%';
        const s = evt.stats;
        liveCounters.copied = s.copied ?? liveCounters.copied;
        liveCounters.updated = s.updated ?? liveCounters.updated;
        liveCounters.skipped = s.skippedDeletes ?? liveCounters.skipped;
        liveCounters.deleted = s.deleted ?? liveCounters.deleted;
        liveCounters.verified = s.verified ?? liveCounters.verified;
        liveCounters.failed = s.failed ?? liveCounters.failed;
        renderSyncCounters();

        statusEl.textContent = `Complete: ${s.copied} copied, ${s.updated} updated, ${s.skippedDeletes} skipped, ${s.deleted} deleted, ${s.verified} verified, ${s.failed} failed.`;
      } else if (evt.type === 'error') {
        statusEl.textContent = `Error: ${evt.error}`;
      }
    },

    renderLogs(logs) {
      const container = document.getElementById('logsContainer');
      if (!logs || logs.length === 0) {
        container.innerHTML = '<p class="empty-state">No activity recorded yet.</p>';
        return;
      }

      container.innerHTML = logs
        .map((log) => {
          const time = new Date(log.timestamp).toLocaleString();
          let summary = log.message || '';
          if (log.type === 'SCAN' && log.stats) {
            summary = `Scanned ${log.stats.totalFiles} files (+${log.stats.added}, ~${log.stats.modified}, -${log.stats.deleted})`;
          } else if (log.type === 'SYNC' && log.stats) {
            summary = `Copied ${log.stats.copied}, Updated ${log.stats.updated}, Skipped ${log.stats.skippedDeletes ?? 0}, Deleted ${log.stats.deleted}, Verified ${log.stats.verified}`;
          }
          return `
            <div class="log-item">
              <div>
                <span class="badge badge-${log.type === 'SYNC_ERROR' ? 'FAILED' : 'UNCHANGED'}">${escapeHtml(log.type)}</span>
                <strong>${escapeHtml(summary)}</strong>
                <div class="mono muted">${escapeHtml(log.srcRoot || '')} &rarr; ${escapeHtml(log.dstRoot || '')}</div>
              </div>
              <span class="muted small-text">${escapeHtml(time)}</span>
            </div>
          `;
        })
        .join('');
    }
  };
})();
