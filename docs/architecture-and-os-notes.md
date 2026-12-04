# SyncFlow: Beginner-Friendly Code & OS Concepts Guide

This guide explains how **SyncFlow** works from top to bottom so you can understand every module and explain it confidently in your Operating Systems mini-project presentation or viva.

---

## 1. Why Three Layers?

| Layer | Technology | Role | OS Concept Demonstrated |
| :--- | :--- | :--- | :--- |
| **Core Engine** | C++ (`engine/`) | Scans directories, computes SHA-256, copies & verifies files | System calls, recursive directory traversal, buffered file I/O, IPC pipes |
| **Backend Server** | Node.js + Express (`backend/`) | Validates paths, spawns engine safely, streams progress, saves logs | Process creation (`spawn`), stream buffering, access control, SSE |
| **Dashboard UI** | HTML/CSS/JS (`frontend/`) | Lets user browse folders, preview diffs, confirm deletes, watch progress | Event-driven UI, safety-first UX |

---

## 2. How the C++ Core Engine Works (`engine/`)

### A. OS Filesystem Abstraction (`include/fs_ops.hpp`, `src/fs_ops.cpp`)
- **Why it exists**: Different compilers/OSes expose directory traversal differently. On Windows with `MinGW GCC 6.3.0`, `<filesystem>` is not bundled, so `fs_ops.cpp` wraps Windows OS system calls (`FindFirstFileW`, `CreateFileW`, `ReadFile`, `WriteFile`, `CreateDirectoryW`, `DeleteFileW`) and converts UTF-8 paths to UTF-16 (`wchar_t`) so even Unicode filenames work cleanly.
- **Security checks inside `fs_ops.cpp`**:
  - `canonicalize_path()` resolves relative segments (`..`, `.`) into a true absolute path via `GetFullPathNameW`.
  - `is_protected_system_path()` blocks drive roots (`C:\`) and OS folders (`C:\Windows`, `C:\Program Files`, etc.).
  - `is_same_or_nested_path()` prevents syncing a folder into itself or a subfolder inside itself (which would cause infinite recursion).
  - `is_safe_relative_path()` blocks `..` traversal in relative file keys.

### B. Recursive Scanner (`include/scanner.hpp`, `src/scanner.cpp`)
- Uses an **iterative Depth-First Search (DFS) stack** (`std::stack`) instead of deep function recursion so deeply nested folders cannot overflow the call stack.
- Detects **symlinks / reparse points** (`FILE_ATTRIBUTE_REPARSE_POINT`) and skips them to prevent infinite directory loops or escaping outside the target folder.
- Normalizes every file's relative path with `/` (forward slashes) and sorts results deterministically.

### C. SHA-256 Cryptographic Hashing (`include/sha256.hpp`, `src/sha256.cpp`)
- Implements the standard **FIPS 180-4 SHA-256** algorithm from scratch with zero external libraries.
- **Why chunked reads matter in OS**: `sha256_file()` reads files in **64 KB (`65536` bytes)** blocks using `ReadFile`. That means hashing a 2 GB video still uses only ~64 KB of RAM!
- Why SHA-256 instead of just checking file size or timestamp?
  - Two files can have the exact same byte size (e.g., `"AAAA"` vs `"BBBB"`), or timestamps can be skewed across drives. Comparing SHA-256 hashes guarantees byte-for-byte accuracy.

### D. Diff Analyzer (`include/analyzer.hpp`, `src/analyzer.cpp`)
- Builds an in-memory hash table (`std::unordered_map`) of Destination files for $O(1)$ average lookup time.
- Classifies every file into one of four states:
  1. `ADDED`: in Source only.
  2. `MODIFIED`: in both, but size or SHA-256 hash differs.
  3. `UNCHANGED`: in both, and SHA-256 hashes match identically.
  4. `DELETED`: in Destination only (flagged for preview; **never deleted automatically**).

### E. Synchronizer & IPC (`include/synchronizer.hpp`, `src/synchronizer.cpp`)
- Creates any missing subfolders in Destination first.
- Copies `ADDED` and `MODIFIED` files in 64 KB chunks and preserves the source modification timestamp (`SetFileTime`).
- **Post-copy integrity check**: immediately hashes the newly written Destination file and verifies `dst_hash == src_hash` before reporting `VERIFIED`.
- **Deletion safety gate**: `DELETED` files are skipped (`SKIP_DELETE`) unless `--confirm-delete` is explicitly passed on the CLI.
- **NDJSON IPC**: prints one JSON object per line to `stdout` and flushes immediately (`std::flush`) so Node.js receives real-time progress events over the OS pipe.

---

## 3. How the Node.js + Express Backend Works (`backend/`)

- **`pathValidator.js`**: Double-checks paths in Node.js before ever launching the C++ binary. Also powers the safe Folder Browser (`GET /api/browse`) and folder creation (`POST /api/browse/mkdir`).
- **`engineRunner.js`**:
  - Uses `child_process.spawn(enginePath, argsArray)` — passing an array of arguments (instead of a shell string) prevents **command injection** attacks.
  - Buffers `stdout` chunks until `\n` to parse NDJSON lines cleanly even if a JSON line arrives split across two OS pipe reads.
- **`syncRoutes.js`**:
  - `POST /api/scan`: runs a read-only diff preview.
  - `POST /api/sync`: refuses `confirmDelete: true` unless `acknowledgedDeleteCount` is explicitly sent, then starts a background sync job and returns a `jobId`.
  - `GET /api/progress/:jobId`: uses **Server-Sent Events (SSE)** to stream live progress events to the browser (and replays buffered events so fast syncs never miss updates).
- **`logService.js`**: Saves scan/sync summaries and errors in `backend/data/activity-logs.json`.

---

## 4. How the Frontend Dashboard Works (`frontend/`)
- **`api.js`**: Clean wrapper over `fetch()` and `EventSource` (for SSE).
- **`ui.js`**: Updates the 6 stat cards, renders filterable diff tables (`All`, `Added`, `Modified`, `Deleted`, `Unchanged`), escapes all file paths against XSS, and animates the live progress bar.
- **`app.js`**: Coordinates the two-step workflow:
  1. **Scan & Preview** (read-only).
  2. **Synchronize**: if `deleted > 0`, opens the **Deletion Confirmation Modal** showing the exact file list and requiring a confirmation checkbox before sending `confirmDelete: true` — or lets the user choose **Sync Without Deleting**.

---

## 5. Quick Viva Questions & Answers

1. **Why did you use C++ for the engine and Node.js for the server?**
   C++ gives fast native OS file I/O and CPU-efficient SHA-256 hashing, while Node.js/Express excels at asynchronous HTTP APIs, SSE streaming, and serving the web dashboard. They communicate via OS child-process pipes (IPC).
2. **How do you prevent accidental data loss?**
   SyncFlow uses a two-phase Scan-then-Sync design. Deletions are only previewed during Scan and are blocked in both the C++ engine (`--confirm-delete`) and Express API (`acknowledgedDeleteCount`) unless the user explicitly checks the confirmation box in the UI.
3. **How do you handle large files without running out of memory?**
   Both file copying (`copy_file_bytes`) and hashing (`sha256_file`) stream data through fixed 64 KB memory buffers.
4. **How do you prevent path traversal and unauthorized file access?**
   Paths are canonicalized (`GetFullPathNameW` / `fs.realpathSync`), drive roots and system folders (`C:\Windows`, etc.) are blocked, identical/nested Source-Destination pairs are rejected, symlinks are skipped during traversal, and relative paths with `..` are rejected.
