# SyncFlow Architecture

This document describes the internal architecture, module responsibilities, IPC protocol, and security boundaries of **SyncFlow – Smart Directory Synchronizer**.

---

## 1. High-Level Layered Design

SyncFlow separates responsibilities across three local layers so that low-level filesystem I/O stays in native C++, process orchestration and access control live in Node.js/Express, and user interaction happens in a stateless web dashboard:

```text
Browser (HTML/CSS/JS)
  │  1. REST JSON (/api/health, /api/browse, /api/validate-paths, /api/scan, /api/sync, /api/logs)
  │  2. Server-Sent Events (/api/progress/:jobId)
  ▼
Express Server (backend/src/server.js)
  │  • Path validation & canonicalization (pathValidator.js)
  │  • Single active sync job lock & spawn orchestration (engineRunner.js)
  │  • Persistent JSON audit log (logService.js)
  │  3. child_process.spawn(enginePath, argsArray) — OS pipe on stdout/stderr
  ▼
C++ Engine (engine/build/syncflow_engine.exe)
  │  • Recursive scanner (scanner.cpp)
  │  • Chunked SHA-256 hasher (sha256.cpp)
  │  • Diff analyzer (analyzer.cpp)
  │  • Verified synchronizer (synchronizer.cpp)
  │  4. Win32 File/Directory System Calls (fs_ops.cpp)
  ▼
Local Windows Filesystem (Source -> Destination)
```

---

## 2. C++ Core Engine (`engine/`)

### 2.1 CLI Entry Point (`engine/src/main.cpp`)
Uses `fs_ops::get_utf8_args()` (`GetCommandLineW` + `CommandLineToArgvW` converted to UTF-8) so Unicode paths passed by Node.js are preserved accurately on Windows.

Supported subcommands:
- `scan-dir <directory>` — Recursively lists files and subdirectories of a single directory as JSON.
- `hash <file>` — Computes and prints the SHA-256 hex digest of a single file as JSON.
- `scan --src <source_dir> --dst <dest_dir>` — Performs read-only diff analysis and outputs a `DiffPlan` JSON object.
- `sync --src <source_dir> --dst <dest_dir> [--confirm-delete]` — Executes one-way sync while streaming NDJSON progress lines to `stdout`.

### 2.2 OS Filesystem & Path Security (`engine/src/fs_ops.cpp`)
- **Unicode & Large-File Support**: Wraps `FindFirstFileW`, `GetFileAttributesW`, `GetFullPathNameW`, `CreateDirectoryW`, `CreateFileW`, `ReadFile`, `WriteFile`, `SetFileTime`, `DeleteFileW`, and `RemoveDirectoryW`.
- **Buffered File Copy (`copy_file_bytes`)**: Streams data through a `65536`-byte (`64 KB`) buffer and preserves source last-write timestamps (`SetFileTime`).
- **Safety Guards**:
  - `is_protected_system_path()` blocks drive roots (`C:\`, `D:\`) and critical Windows directories (`C:\Windows`, `C:\Program Files`, `C:\Program Files (x86)`, `C:\ProgramData`, `C:\System Volume Information`, `C:\$Recycle.Bin`, `C:\Recovery`).
  - `is_same_or_nested_path()` prevents identical folders or one folder nested inside the other.
  - `is_safe_relative_path()` rejects drive prefixes, leading slashes, `.` and `..` segments.

### 2.3 Recursive Scanner (`engine/src/scanner.cpp`)
- Walks directories using an explicit `std::stack<std::pair<std::string, std::string>>` (iterative DFS) to avoid call-stack overflow on deep directory trees.
- Skips entries marked `FILE_ATTRIBUTE_REPARSE_POINT` (`skipped_symlinks`) to prevent symlink cycles or escaping outside the root directory.
- Normalizes relative paths to forward slashes (`/`) and sorts `directories` and `files` lexicographically.

### 2.4 SHA-256 & Diff Analyzer (`engine/src/sha256.cpp`, `engine/src/analyzer.cpp`)
- `Sha256` implements FIPS 180-4 message scheduling, compression rounds, and bit-length padding.
- `sha256_file()` reads files in `64 KB` chunks via `CreateFileW` / `ReadFile`.
- `analyze_diff()` builds an `std::unordered_map` of destination files and classifies every entry:
  1. Missing in Destination → `ADDED` (hashes source file for preview).
  2. Present in both, sizes differ → `MODIFIED` (hashes both files).
  3. Present in both, sizes equal → hashes both files; unequal digests → `MODIFIED`, equal digests → `UNCHANGED`.
  4. Present only in Destination → `DELETED` (marked for preview only).

### 2.5 Synchronizer & NDJSON IPC Protocol (`engine/src/synchronizer.cpp`)
`run_synchronization()` emits newline-delimited JSON (`NDJSON`) flushed immediately after each line (`std::flush`):
1. **Start event**:
   `{"type":"start","srcRoot":"...","dstRoot":"...","totalOperations":N,"pendingDeletes":D,"bytesToTransfer":B,"confirmDelete":false}`
2. **Per-file progress events**:
   `{"type":"progress","completed":i,"total":N,"percent":P,"operation":"COPY|UPDATE|DELETE|SKIP_DELETE|BLOCKED","relativePath":"...","status":"VERIFIED|DELETED|SKIPPED|FAILED","sha256":"...","bytes":S,"message":"..."}`
3. **Completion event**:
   `{"type":"complete","ok":true,"stats":{"copied":...,"updated":...,"deleted":...,"skippedDeletes":...,"unchanged":...,"verified":...,"failed":...,"dirsCreated":...,"bytesCopied":...},"errors":[...]}`
4. **Fatal pre-sync error event**:
   `{"type":"error","error":"..."}`

After copying any `ADDED` or `MODIFIED` file, `run_synchronization()` re-hashes the written destination file (`sha256_file`) and verifies `dst_hash == expected_hash`. Destination-only files are skipped (`SKIP_DELETE`) unless `--confirm-delete` was explicitly supplied; when `--confirm-delete` is enabled, empty destination-only directories are also removed bottom-up (deepest path first).

---

## 3. Node.js + Express Backend (`backend/`)

### 3.1 Server & Middleware (`server.js`, `errorHandler.js`)
- Binds exclusively to `127.0.0.1` (default port `3000`).
- Serves static frontend assets from `frontend/` and mounts `/api` routes.

### 3.2 Path Validator (`services/pathValidator.js`)
- Uses `fs.realpathSync.native()` (expanding Windows 8.3 short paths such as `JAYYAD~1` and resolving junctions) before validating paths.
- Enforces user isolation inside `C:\Users`: blocks `C:\Users` itself and any profile tree other than the current user's `os.homedir()`.
- Powers safe browsing (`listSafeDirectory`) and safe subfolder creation (`createSafeDirectory`), rejecting invalid Windows filename characters (`\/:*?"<>|`).

### 3.3 Engine Runner & Concurrency Control (`services/engineRunner.js`)
- Both `runScan()` and `startSyncJob()` spawn `syncflow_engine.exe` with `child_process.spawn(enginePath, argsArray, { stdio: ['ignore', 'pipe', 'pipe'] })` (no shell execution).
- Buffers `stdout` chunks across pipe reads until `\n` before calling `JSON.parse`.
- Enforces a **single active sync lock** via `getActiveSyncJob()`: if any job has `status === 'running'`, `startSyncJob()` throws a `409 Conflict` error.
- Retains completed job event buffers for 10 minutes so SSE clients connecting slightly after job start receive replayed events without missing fast syncs.

### 3.4 Audit Logging (`services/logService.js`)
- Persists up to `200` recent `SCAN`, `SYNC`, and `SYNC_ERROR` records in `backend/data/activity-logs.json`.

---

## 4. Frontend Dashboard (`frontend/`)

- **`index.html` & `css/styles.css`**: Responsive CSS Grid shell with a fixed desktop sidebar (collapsible mobile drawer below `900px`), dark navy/black background with radial blue/purple ambient glows, and translucent glass cards.
- **`js/api.js`**: Wraps `fetch()` calls and manages `EventSource` lifecycle, closing the SSE stream cleanly on `complete`, `error`, or stream failure.
- **`js/ui.js`**: Formats byte sizes, truncates SHA-256 digests with full hover tooltips, escapes HTML (`escapeHtml`) to prevent XSS on file names, and updates live sync counters.
- **`js/app.js`**: Coordinates health polling, folder browsing, path validation, diff filtering/searching, the mandatory Deletion Preview & Confirmation modal, live SSE updates, and automatic post-sync re-scanning.
