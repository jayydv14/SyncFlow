// Main frontend controller for SyncFlow dashboard

(function () {
  const Api = window.SyncFlowApi;
  const UI = window.SyncFlowUI;

  const state = {
    lastPlan: null,
    activeFilter: 'ALL',
    searchTerm: '',
    browseTargetInputId: null,
    browseCurrentPath: '',
    closeActiveSse: null
  };

  const srcInput = document.getElementById('srcPathInput');
  const dstInput = document.getElementById('dstPathInput');
  const validateBtn = document.getElementById('validateBtn');
  const scanBtn = document.getElementById('scanBtn');
  const syncBtn = document.getElementById('syncBtn');
  const scanHint = document.getElementById('scanHint');
  const sidebar = document.getElementById('sidebar');

  async function refreshHealth() {
    try {
      const data = await Api.checkHealth();
      UI.setHealth(true, data);
    } catch {
      UI.setHealth(false, null);
    }
  }

  async function refreshLogs() {
    try {
      const data = await Api.getLogs();
      UI.renderLogs(data.logs);
    } catch {
      document.getElementById('logsContainer').innerHTML =
        '<p class="empty-state">Unable to load activity logs from backend.</p>';
    }
  }

  async function init() {
    await Promise.all([refreshHealth(), refreshLogs()]);
  }

  function invalidateScan() {
    state.lastPlan = null;
    syncBtn.disabled = true;
    scanHint.textContent = 'Click Scan & Compare to inspect differences.';
  }

  async function validateSelectedPaths(silentIfIncomplete = false) {
    const srcPath = srcInput.value.trim();
    const dstPath = dstInput.value.trim();
    if (!srcPath || !dstPath) {
      if (!silentIfIncomplete) {
        UI.showBanner('Please select both Source and Destination directories.', true);
      }
      UI.setPathInfo({
        srcText: srcPath ? `Selected: ${srcPath}` : 'Not selected yet',
        dstText: dstPath ? `Selected: ${dstPath}` : 'Not selected yet',
        valid: false
      });
      return false;
    }

    validateBtn.disabled = true;
    validateBtn.textContent = 'Validating...';
    try {
      const res = await Api.validatePaths(srcPath, dstPath);
      srcInput.value = res.srcCanonical;
      dstInput.value = res.dstCanonical;
      UI.setPathInfo({
        srcText: `Valid Source: ${res.srcCanonical}`,
        dstText: `Valid Destination: ${res.dstCanonical}`,
        valid: true
      });
      UI.showBanner('Directory paths validated successfully. Ready to scan.');
      return true;
    } catch (err) {
      UI.setPathInfo({
        srcText: `Selected: ${srcPath}`,
        dstText: `Selected: ${dstPath}`,
        valid: false
      });
      UI.showBanner(err.message, true);
      return false;
    } finally {
      validateBtn.disabled = false;
      validateBtn.textContent = 'Validate Paths';
    }
  }

  srcInput.addEventListener('input', () => {
    invalidateScan();
    UI.setPathInfo({
      srcText: srcInput.value.trim() ? `Pending validation: ${srcInput.value.trim()}` : 'Not selected yet',
      dstText: dstInput.value.trim() ? `Pending validation: ${dstInput.value.trim()}` : 'Not selected yet',
      valid: false
    });
  });

  dstInput.addEventListener('input', () => {
    invalidateScan();
    UI.setPathInfo({
      srcText: srcInput.value.trim() ? `Pending validation: ${srcInput.value.trim()}` : 'Not selected yet',
      dstText: dstInput.value.trim() ? `Pending validation: ${dstInput.value.trim()}` : 'Not selected yet',
      valid: false
    });
  });

  validateBtn.addEventListener('click', () => validateSelectedPaths(false));

  scanBtn.addEventListener('click', async () => {
    const srcPath = srcInput.value.trim();
    const dstPath = dstInput.value.trim();

    UI.hideBanner();
    scanBtn.disabled = true;
    scanBtn.textContent = 'Scanning...';
    syncBtn.disabled = true;

    try {
      const plan = await Api.scanDirectories(srcPath, dstPath);
      state.lastPlan = plan;
      srcInput.value = plan.srcRoot;
      dstInput.value = plan.dstRoot;

      UI.setPathInfo({
        srcText: `Source: ${plan.srcRoot}`,
        dstText: `Destination: ${plan.dstRoot}`,
        valid: true
      });
      UI.updateStats(plan.stats);
      UI.renderDiffTable(plan.items, state.activeFilter, state.searchTerm);

      const hasWork =
        plan.stats.added > 0 ||
        plan.stats.modified > 0 ||
        plan.stats.deleted > 0 ||
        plan.stats.dirsToCreate > 0;

      syncBtn.disabled = !hasWork;
      if (hasWork) {
        UI.showBanner(
          `Scan complete: ${plan.stats.added} added, ${plan.stats.modified} modified, ${plan.stats.deleted} pending deletion.`
        );
        scanHint.textContent = plan.stats.deleted > 0
          ? 'Deletions detected: explicit confirmation will be requested before deleting.'
          : 'Ready to synchronize.';
      } else {
        UI.showBanner('Directories are already 100% synchronized (all SHA-256 digests match).');
        scanHint.textContent = 'No changes to synchronize.';
      }

      await refreshLogs();
    } catch (err) {
      UI.showBanner(err.message, true);
    } finally {
      scanBtn.disabled = false;
      scanBtn.textContent = 'Scan & Compare';
    }
  });

  // Filter tabs & search
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeFilter = btn.dataset.filter;
      if (state.lastPlan) {
        UI.renderDiffTable(state.lastPlan.items, state.activeFilter, state.searchTerm);
      }
    });
  });

  document.getElementById('searchFilesInput').addEventListener('input', (e) => {
    state.searchTerm = e.target.value;
    if (state.lastPlan) {
      UI.renderDiffTable(state.lastPlan.items, state.activeFilter, state.searchTerm);
    }
  });

  // Synchronize button (deletion disabled by default; requires explicit modal confirmation)
  syncBtn.addEventListener('click', () => {
    if (!state.lastPlan) return;
    const deletedItems = state.lastPlan.items.filter((i) => i.action === 'DELETED');
    if (deletedItems.length > 0) {
      openDeleteModal(deletedItems, state.lastPlan.stats.bytesToDelete || 0);
    } else {
      executeSync({ confirmDelete: false, acknowledgedDeleteCount: 0 });
    }
  });

  async function executeSync({ confirmDelete, acknowledgedDeleteCount }) {
    if (!state.lastPlan) return;

    if (state.closeActiveSse) {
      state.closeActiveSse();
      state.closeActiveSse = null;
    }

    scanBtn.disabled = true;
    syncBtn.disabled = true;
    syncBtn.textContent = 'Synchronizing...';
    UI.resetProgress();

    try {
      const { jobId } = await Api.startSync({
        srcPath: state.lastPlan.srcRoot,
        dstPath: state.lastPlan.dstRoot,
        confirmDelete,
        acknowledgedDeleteCount
      });

      await refreshHealth();

      state.closeActiveSse = Api.subscribeProgress(
        jobId,
        async (evt) => {
          UI.applyProgressEvent(evt);
          if (evt.type === 'complete' || evt.type === 'error') {
            if (state.closeActiveSse) {
              state.closeActiveSse();
              state.closeActiveSse = null;
            }
            scanBtn.disabled = false;
            syncBtn.textContent = 'Synchronize';

            try {
              const updatedPlan = await Api.scanDirectories(
                state.lastPlan.srcRoot,
                state.lastPlan.dstRoot
              );
              state.lastPlan = updatedPlan;
              UI.updateStats(updatedPlan.stats);
              UI.renderDiffTable(updatedPlan.items, state.activeFilter, state.searchTerm);
              const remaining =
                updatedPlan.stats.added +
                updatedPlan.stats.modified +
                updatedPlan.stats.deleted +
                updatedPlan.stats.dirsToCreate;
              syncBtn.disabled = remaining === 0;
              if (remaining === 0) {
                UI.showBanner('Synchronization complete — directories are 100% in sync (SHA-256 verified).');
                scanHint.textContent = 'All files match.';
              } else {
                UI.showBanner(
                  `Sync finished with ${updatedPlan.stats.deleted} pending deletion(s) preserved.`
                );
                scanHint.textContent = 'Pending deletions require confirmation to remove.';
              }
            } catch {
              // Ignore post-sync refresh error
            }
            await Promise.all([refreshHealth(), refreshLogs()]);
          }
        },
        (err) => {
          UI.showBanner(err.message, true);
          scanBtn.disabled = false;
          syncBtn.textContent = 'Synchronize';
        }
      );
    } catch (err) {
      UI.showBanner(err.message, true);
      scanBtn.disabled = false;
      syncBtn.disabled = false;
      syncBtn.textContent = 'Synchronize';
    }
  }

  window.addEventListener('beforeunload', () => {
    if (state.closeActiveSse) {
      state.closeActiveSse();
      state.closeActiveSse = null;
    }
  });

  // Deletion Confirmation Modal
  const deleteModal = document.getElementById('deleteModal');
  const deleteAckCheckbox = document.getElementById('deleteAckCheckbox');
  const confirmDeleteSyncBtn = document.getElementById('confirmDeleteSyncBtn');

  function openDeleteModal(deletedItems, bytesToDelete) {
    document.getElementById('deleteCountLabel').textContent = deletedItems.length;
    document.getElementById('deleteBytesLabel').textContent = UI.formatBytes(bytesToDelete);
    document.getElementById('deletePreviewList').innerHTML = deletedItems
      .map(
        (item) =>
          `<li><span>${UI.escapeHtml(item.relativePath)}</span><span>${UI.formatBytes(item.dstSize)}</span></li>`
      )
      .join('');
    deleteAckCheckbox.checked = false;
    confirmDeleteSyncBtn.disabled = true;
    deleteModal.classList.remove('hidden');
  }

  function closeDeleteModal() {
    deleteModal.classList.add('hidden');
  }

  deleteAckCheckbox.addEventListener('change', () => {
    confirmDeleteSyncBtn.disabled = !deleteAckCheckbox.checked;
  });

  document.getElementById('closeDeleteBtn').addEventListener('click', closeDeleteModal);
  document.getElementById('cancelSyncBtn').addEventListener('click', closeDeleteModal);

  document.getElementById('syncKeepFilesBtn').addEventListener('click', () => {
    closeDeleteModal();
    executeSync({ confirmDelete: false, acknowledgedDeleteCount: 0 });
  });

  confirmDeleteSyncBtn.addEventListener('click', () => {
    if (!deleteAckCheckbox.checked || !state.lastPlan) return;
    const deleteCount = state.lastPlan.stats.deleted;
    closeDeleteModal();
    executeSync({ confirmDelete: true, acknowledgedDeleteCount: deleteCount });
  });

  // Safe Folder Browser Modal
  const browseModal = document.getElementById('browseModal');
  const browseDirList = document.getElementById('browseDirList');
  const browseCurrentPath = document.getElementById('browseCurrentPath');
  const browseShortcuts = document.getElementById('browseShortcuts');
  const browseError = document.getElementById('browseError');
  const browseUpBtn = document.getElementById('browseUpBtn');
  const newFolderInput = document.getElementById('newFolderInput');

  let browseParentPath = null;

  async function loadBrowsePath(dirPath) {
    browseError.classList.add('hidden');
    browseDirList.innerHTML = '<li class="empty-state">Loading folders...</li>';
    try {
      const data = await Api.browseDirectory(dirPath);
      state.browseCurrentPath = data.currentPath;
      browseParentPath = data.parentPath;
      browseCurrentPath.textContent = data.currentPath;
      browseUpBtn.disabled = !data.parentPath;

      browseShortcuts.innerHTML = '';
      data.shortcuts.forEach((sc) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondary btn-xs';
        btn.textContent = sc.name;
        btn.addEventListener('click', () => loadBrowsePath(sc.path));
        browseShortcuts.appendChild(btn);
      });

      browseDirList.innerHTML = '';
      if (data.directories.length === 0) {
        browseDirList.innerHTML = '<li class="empty-state">No subdirectories inside this folder.</li>';
      } else {
        data.directories.forEach((dir) => {
          const li = document.createElement('li');
          li.className = 'dir-item';
          li.textContent = `📁 ${dir.name}`;
          li.addEventListener('click', () => loadBrowsePath(dir.path));
          browseDirList.appendChild(li);
        });
      }
    } catch (err) {
      browseDirList.innerHTML = '';
      browseError.textContent = err.message;
      browseError.classList.remove('hidden');
    }
  }

  function openBrowseModal(targetInputId) {
    state.browseTargetInputId = targetInputId;
    const initial = document.getElementById(targetInputId).value.trim();
    newFolderInput.value = '';
    browseCurrentPath.textContent = 'Loading...';
    browseUpBtn.disabled = true;
    browseModal.classList.remove('hidden');
    loadBrowsePath(initial);
  }

  function closeBrowseModal() {
    browseModal.classList.add('hidden');
  }

  document.getElementById('browseSrcBtn').addEventListener('click', () => openBrowseModal('srcPathInput'));
  document.getElementById('browseDstBtn').addEventListener('click', () => openBrowseModal('dstPathInput'));
  document.getElementById('closeBrowseBtn').addEventListener('click', closeBrowseModal);
  document.getElementById('cancelBrowseBtn').addEventListener('click', closeBrowseModal);

  browseUpBtn.addEventListener('click', () => {
    if (browseParentPath) loadBrowsePath(browseParentPath);
  });

  document.getElementById('createFolderBtn').addEventListener('click', async () => {
    const folderName = newFolderInput.value.trim();
    if (!folderName || !state.browseCurrentPath) return;
    browseError.classList.add('hidden');
    try {
      const res = await Api.createFolder(state.browseCurrentPath, folderName);
      newFolderInput.value = '';
      await loadBrowsePath(res.createdPath);
    } catch (err) {
      browseError.textContent = err.message;
      browseError.classList.remove('hidden');
    }
  });

  document.getElementById('selectFolderBtn').addEventListener('click', async () => {
    if (state.browseTargetInputId && state.browseCurrentPath) {
      document.getElementById(state.browseTargetInputId).value = state.browseCurrentPath;
      invalidateScan();
    }
    closeBrowseModal();
    await validateSelectedPaths(true);
  });

  // Sidebar navigation & mobile drawer
  document.querySelectorAll('.nav-link').forEach((link) => {
    link.addEventListener('click', () => {
      document.querySelectorAll('.nav-link').forEach((l) => l.classList.remove('active'));
      link.classList.add('active');
      sidebar.classList.remove('open');
    });
  });

  document.getElementById('openSidebarBtn').addEventListener('click', () => sidebar.classList.add('open'));
  document.getElementById('closeSidebarBtn').addEventListener('click', () => sidebar.classList.remove('open'));

  document.getElementById('refreshHealthBtn').addEventListener('click', refreshHealth);
  document.getElementById('refreshLogsBtn').addEventListener('click', refreshLogs);
  document.getElementById('clearLogsBtn').addEventListener('click', async () => {
    await Api.clearLogs();
    await refreshLogs();
  });

  init();
})();
