# SyncFlow Testing Report & Verification Guide

This document describes all automated and browser-based tests verified against the **SyncFlow** codebase.

---

## 1. Automated Test Suites

Run every test script from the repository root (`SyncFlow/`):

| Test Script | Scope | Key Assertions Verified |
| :--- | :--- | :--- |
| [tests/engine/test_phase1.js](../tests/engine/test_phase1.js) | C++ Recursive Scanner | Detects nested files, empty directories, exact byte totals (`33` bytes across `2` files and `3` dirs); blocks protected `C:\Windows`. |
| [tests/engine/test_phase2.js](../tests/engine/test_phase2.js) | C++ SHA-256 & Diff Analyzer | Matches Node.js `crypto` SHA-256 digests on empty and binary files; detects same-size content edits (`"AAAA"` vs `"BBBB"`); classifies `ADDED`, `MODIFIED`, `DELETED`, `UNCHANGED`; rejects nested `src`/`dst`. |
| [tests/engine/test_phase3.js](../tests/engine/test_phase3.js) | C++ Synchronizer & Safety Gate | Verifies post-copy SHA-256 hashes; preserves destination orphan files without `--confirm-delete` (`skippedDeletes: 1`); deletes orphan files and cleans empty `stale_dir` only with `--confirm-delete` (`deleted: 1`). |
| [tests/engine/test_sync_comprehensive.js](../tests/engine/test_sync_comprehensive.js) | Comprehensive C++ Sync Edge Cases | Tests multi-level missing directories (`a/b/c/deep.txt`), nested empty dirs (`empty_sub/inner_empty`), same-size modification, `pendingDeletes` in `start` event, 100% source SHA-256 preservation, and clear error JSON on nonexistent source path. |
| [tests/backend/run_tests.js](../tests/backend/run_tests.js) | Express API, Security & SSE | Tests `GET /api/health` (`engineAvailable`, `activeJobId`), blocked system/user paths (`C:\Windows`, `C:\`, `C:\Users`, `C:\Users\Public`), nested pair rejection, `GET /api/browse`, `POST /api/browse/mkdir`, `..` folder rejection, `POST /api/scan`, `409 Conflict` on simultaneous sync requests, `400` when `acknowledgedDeleteCount` is omitted, SSE `start`/`VERIFIED`/`complete` events, source preservation, `404` on unknown job, `500` on missing engine binary, and `GET`/`DELETE /api/logs`. |
| [tests/test_e2e.js](../tests/test_e2e.js) | Full-Stack End-to-End | Verifies HTTP `200` on all frontend static assets (`/`, `styles.css`, `api.js`, `ui.js`, `app.js`), `200 KB` multi-chunk (`> 64 KB`) binary transfer + SHA-256 integrity, Unicode filename (`notes – हिंदी.txt`), empty folders, safe sync vs confirmed deletion, and zero-diff post-sync scan. |

### Commands to Run All Automated Suites
```powershell
node tests/engine/test_phase1.js
node tests/engine/test_phase2.js
node tests/engine/test_phase3.js
node tests/engine/test_sync_comprehensive.js
node tests/backend/run_tests.js
node tests/test_e2e.js
```

Or run the backend test suite via npm:
```powershell
cd backend
npm test
```

---

## 2. Observed Automated Test Output

```text
Phase 1 scanner tests PASSED: { fileCount: 2, dirCount: 3, totalBytes: 33 }
Phase 2 SHA-256 & diff analyzer tests PASSED: {
  totalFiles: 4,
  added: 1,
  modified: 1,
  deleted: 1,
  unchanged: 1,
  dirsToCreate: 0,
  bytesToTransfer: 13,
  bytesToDelete: 6
}
Phase 3 synchronizer & safety gate tests PASSED: {
  safeRun: {
    copied: 1,
    updated: 1,
    deleted: 0,
    skippedDeletes: 1,
    unchanged: 0,
    verified: 2,
    failed: 0,
    dirsCreated: 1,
    bytesCopied: 22
  },
  confirmedDeleteRun: {
    copied: 0,
    updated: 0,
    deleted: 1,
    skippedDeletes: 0,
    unchanged: 2,
    verified: 0,
    failed: 0,
    dirsCreated: 0,
    bytesCopied: 0
  }
}
Comprehensive synchronization tests PASSED! {
  safeSyncStats: {
    copied: 2,
    updated: 1,
    deleted: 0,
    skippedDeletes: 1,
    unchanged: 1,
    verified: 3,
    failed: 0,
    dirsCreated: 5,
    bytesCopied: 61
  },
  confirmedDeleteStats: {
    copied: 0,
    updated: 0,
    deleted: 1,
    skippedDeletes: 0,
    unchanged: 4,
    verified: 0,
    failed: 0,
    dirsCreated: 0,
    bytesCopied: 0
  }
}
Phase 4 backend integration & security tests PASSED! Log entries verified: 3
End-to-End (E2E) verification PASSED across static UI, 200KB chunked SHA-256, Unicode paths, empty dirs, and confirmed deletion!
```

---

## 3. Headless Browser & Responsive UI Verification

Verified against the live Express server using headless Chrome via Chrome DevTools Protocol (CDP):

- **Health Status**: Verified `#backendStatusPill` (`Connected`) and `#engineStatusPill` (`Ready`).
- **Folder Browser & Validation**: Navigated directories interactively via `GET /api/browse`, selected Source (`ProjectSource`) and Destination (`ProjectBackup`), and confirmed `POST /api/validate-paths` populated valid path indicators.
- **Scan & Comparison Table**: Verified `4` scanned files (`added: 1`, `modified: 1`, `deleted: 1`, `unchanged: 1`) rendered in the comparison table.
- **Deletion Confirmation Modal**: Verified clicking **Synchronize** opens the deletion modal listing `legacy_notes.txt (30 B)` with **Confirm Delete & Sync** disabled until the confirmation checkbox is checked.
- **Live SSE Progress**: Verified real-time `100%` completion, operation counters (`copied: 1`, `updated: 1`, `skipped: 0`, `deleted: 1`, `verified: 2`, `failed: 0`), post-sync re-scan (`unchanged: 3`), and `3` rendered activity logs.
- **Responsive Mobile Layout (`390×844`)**: Verified mobile topbar visibility and zero horizontal overflow (`scrollWidth: 390 === innerWidth: 390`).
- **Console Hygiene**: `0` console errors and `0` uncaught exceptions.
