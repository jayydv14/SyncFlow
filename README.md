# SyncFlow – Smart Directory Synchronizer

A modular Operating Systems project built with a **C++ synchronization engine**, **Node.js + Express backend**, **FIPS 180-4 SHA-256 integrity verification**, and a **responsive web dashboard** for safe, one-way local directory synchronization on Windows.

---

## 1. Overview

SyncFlow synchronizes files and nested directory trees from a **Source** folder to a **Destination** folder (`Source -> Destination`). Before any file is written or removed, SyncFlow performs a read-only comparison scan using file sizes and **SHA-256** cryptographic digests, displays every proposed action (`ADDED`, `MODIFIED`, `DELETED`, `UNCHANGED`), streams live synchronization progress over **Server-Sent Events (SSE)**, and enforces explicit user confirmation before deleting any destination-only file.

---

## 2. Problem Statement & Motivation

Naive folder-copy scripts and basic timestamp-based utilities suffer from three common issues:
1. **Silent corruption or missed edits**: Relying only on file size or modification timestamps (`mtime`) can miss edits that preserve byte length or misclassify identical files whose timestamps drifted.
2. **Accidental data loss**: Running a mirror command without previewing orphaned destination files can permanently delete important data.
3. **Lack of observability**: Command-line scripts rarely provide structured per-file progress, cryptographic post-copy verification, or persistent audit logs.

SyncFlow solves these problems while demonstrating core Operating Systems concepts—recursive directory traversal, buffered file I/O, cryptographic hashing, process spawning, IPC via pipes, path canonicalization, and access control—in a clean 3-tier local architecture.

---

## 3. Key Features

- **Safe Directory Browsing & Path Validation**: Built-in Folder Browser modal and strict validation that blocks drive roots (`C:\`), OS system folders (`C:\Windows`, `C:\Program Files`, etc.), other Windows user profiles under `C:\Users`, `..` traversal, and identical or nested Source/Destination pairs.
- **Recursive Directory & Empty-Folder Scanning**: Iterative DFS traversal detects files across nested subdirectories and preserves empty source folders.
- **SHA-256 Diff Analysis & Post-Copy Verification**: Computes chunked (`64 KB`) SHA-256 hashes during both scanning and post-copy verification (`VERIFIED`).
- **Two-Step Preview & Mandatory Deletion Confirmation**: Deletions are disabled by default; destination-only files are flagged in preview (`DELETED`) and never removed unless explicitly confirmed in both the UI modal and backend request (`acknowledgedDeleteCount` + `--confirm-delete`).
- **Real-Time Progress Streaming (SSE)**: Streams live `NDJSON` progress events from the C++ engine through Express SSE to update the progress bar, live counters (`Copied`, `Updated`, `Skipped`, `Deleted`, `Verified`, `Failed`), and activity feed.
- **Single Active Sync Lock**: Prevents simultaneous conflicting synchronization runs with HTTP `409 Conflict`.
- **Persistent Activity Logs**: Records scan summaries, sync results, and errors in `backend/data/activity-logs.json`.
- **Modern Responsive Dashboard**: Dark glassmorphic UI with sidebar navigation, filterable diff table, live backend/C++ engine health status, and mobile support.

---

## 4. Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Core Engine** | C++ (`-std=c++1z`, MinGW GCC 6.3.0, Win32 APIs) | Recursive scanning, SHA-256 hashing, file copying, verified sync |
| **Backend API** | Node.js `v24.22.0`, Express `^4.21.2` | Path validation, `child_process.spawn` IPC, SSE streaming, log persistence |
| **Frontend Dashboard** | HTML5, CSS3, Vanilla JavaScript (`fetch`, `EventSource`) | Responsive dashboard, folder browser modal, deletion confirmation, live UI |
| **Integrity Verification** | Custom FIPS 180-4 SHA-256 (`sha256.cpp`) | Chunked `64 KB` digest calculation and post-copy verification |

---

## 5. System Architecture

```text
+-----------------------------------+
|  Frontend Dashboard (HTML/CSS/JS) |
|  - Folder Browser & Path Info     |
|  - Diff Preview & Delete Modal    |
|  - SSE Progress Bar & Audit Logs  |
+-----------------+-----------------+
                  |  HTTP REST (JSON) + SSE (/api/progress/:jobId)
                  v
+-----------------------------------+
|  Node.js + Express Backend        |
|  - pathValidator.js (Security)    |
|  - engineRunner.js (spawn + IPC)  |
|  - logService.js (Audit JSON)     |
+-----------------+-----------------+
                  |  child_process.spawn (argument array, NDJSON stdout pipe)
                  v
+-----------------------------------+
|  C++ Sync Engine                  |
|  (engine/build/syncflow_engine)   |
|  - scanner.cpp (Iterative DFS)    |
|  - sha256.cpp (64 KB chunks)      |
|  - analyzer.cpp (DiffPlan)        |
|  - synchronizer.cpp (Copy/Verify) |
+-----------------+-----------------+
                  |  Win32 File & Directory APIs
                  v
+-----------------------------------+
|  Local File System (Src -> Dst)   |
+-----------------------------------+
```

For a deep dive into internal data flows, IPC formats, and OS concepts, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## 6. How Directory Comparison Works

When `POST /api/scan` invokes `syncflow_engine.exe scan --src <src> --dst <dst>`:
1. Both Source and Destination paths are canonicalized and validated.
2. `scan_directory()` traverses both trees using an iterative DFS stack (`std::stack`), skipping symlinks/reparse points (`FILE_ATTRIBUTE_REPARSE_POINT`) to avoid directory cycles.
3. Missing subdirectories (`dirs_to_create`) are identified by comparing Source directories against Destination directories.
4. Destination files are indexed in an `std::unordered_map` by normalized relative path (`/` separators) for $O(1)$ lookup:
   - **Source only** → `ADDED`
   - **Both, different size** → `MODIFIED`
   - **Both, equal size** → SHA-256 hashes of both files are compared (`srcHash != dstHash` → `MODIFIED`, `srcHash == dstHash` → `UNCHANGED`)
   - **Destination only** → `DELETED` (flagged for preview only)

---

## 7. How SHA-256 Verification Works

- `engine/src/sha256.cpp` implements FIPS 180-4 SHA-256 directly in C++ without external cryptographic libraries.
- `sha256_file()` reads files sequentially in fixed **64 KB (`65536`-byte)** chunks via Win32 `CreateFileW` and `ReadFile`, keeping RAM usage constant regardless of file size.
- During `sync`, every newly copied (`ADDED`) or overwritten (`MODIFIED`) destination file is immediately re-hashed and compared against the source file's SHA-256 digest. Only on an exact digest match is the file reported as `VERIFIED`.

---

## 8. Synchronization Workflow

1. **Select & Validate**: Pick Source and Destination via the Folder Browser (`GET /api/browse`) or paste local paths (`POST /api/validate-paths`).
2. **Scan & Preview**: Click **Scan & Compare** (`POST /api/scan`) to inspect summary counters and every file's action (`ADDED`, `MODIFIED`, `DELETED`, `UNCHANGED`).
3. **Confirm Deletions (If Any)**: Clicking **Synchronize** when `deleted > 0` opens the **Deletion Preview & Confirmation** modal listing every file to be removed. The user can:
   - **Cancel**
   - **Sync Without Deleting** (`confirmDelete: false`)
   - **Confirm Delete & Sync** (checkbox required; sends `confirmDelete: true` and `acknowledgedDeleteCount`)
4. **Live Execution & Verification**: Express spawns `syncflow_engine.exe sync` and streams `start`, per-file `progress`, and `complete` NDJSON events over `/api/progress/:jobId`.
5. **Post-Sync Refresh**: The UI closes the SSE stream, reloads `/api/health` and `/api/logs`, and re-scans to confirm 100% synchronization.

---

## 9. Project Folder Structure

```text
SyncFlow/
├── engine/
│   ├── include/
│   │   ├── analyzer.hpp            # DiffAction, DiffItem, DiffPlan declarations
│   │   ├── fs_ops.hpp              # OS filesystem & path security declarations
│   │   ├── json_writer.hpp         # JSON escaping helpers
│   │   ├── scanner.hpp             # FileEntry & ScanResult declarations
│   │   ├── sha256.hpp              # Sha256 class & file-hash API
│   │   └── synchronizer.hpp        # SyncOptions, SyncSummary, run_synchronization
│   ├── src/
│   │   ├── analyzer.cpp            # Source vs Destination diff engine
│   │   ├── fs_ops.cpp              # Win32 UTF-16 file/dir APIs & path guards
│   │   ├── main.cpp                # CLI entry point (scan-dir, hash, scan, sync)
│   │   ├── scanner.cpp             # Iterative DFS directory scanner
│   │   ├── sha256.cpp              # Chunked FIPS 180-4 SHA-256 implementation
│   │   └── synchronizer.cpp        # Copy, verify, gated deletion, NDJSON stream
│   ├── build/
│   │   └── syncflow_engine.exe     # Compiled Windows executable
│   └── Makefile                    # MinGW g++ build configuration
├── backend/
│   ├── data/
│   │   └── activity-logs.json      # Persisted scan & sync audit logs
│   ├── src/
│   │   ├── middleware/
│   │   │   └── errorHandler.js     # Central Express JSON error handler
│   │   ├── routes/
│   │   │   └── syncRoutes.js       # REST & SSE API routes
│   │   ├── services/
│   │   │   ├── engineRunner.js     # child_process.spawn + NDJSON parser + job lock
│   │   │   ├── logService.js       # Activity log storage (max 200 entries)
│   │   │   └── pathValidator.js    # Canonicalization, system path & user isolation
│   │   └── server.js               # Express app factory & 127.0.0.1:3000 listener
│   ├── package.json
│   └── package-lock.json
├── frontend/
│   ├── css/styles.css              # Dark glassmorphic responsive styles
│   ├── js/
│   │   ├── api.js                  # fetch wrappers & EventSource SSE client
│   │   ├── ui.js                   # DOM rendering, counters, table, logs
│   │   └── app.js                  # Dashboard state, modals, navigation
│   └── index.html                  # Dashboard markup & modals
├── tests/
│   ├── engine/
│   │   ├── test_phase1.js          # Recursive scanner & system path block tests
│   │   ├── test_phase2.js          # SHA-256 & diff classification tests
│   │   ├── test_phase3.js          # Sync & --confirm-delete safety gate tests
│   │   └── test_sync_comprehensive.js # Multi-case sync & source preservation tests
│   ├── backend/
│   │   └── run_tests.js            # Express API, 409 lock, SSE & security tests
│   └── test_e2e.js                 # Full stack 200 KB binary & Unicode E2E test
├── docs/
│   ├── screenshots/                # Verified UI screenshots
│   ├── ARCHITECTURE.md             # System & OS architecture deep dive
│   ├── TESTING.md                  # Test suite documentation & verified outputs
│   └── architecture-and-os-notes.md # Beginner study & viva notes
├── .gitignore
└── README.md
```

---

## 10. Prerequisites & Installation (Windows)

- **Windows 10 / 11**
- **MinGW `g++` and `mingw32-make`** (tested with `MinGW.org GCC 6.3.0` at `C:\MinGW\bin\`)
- **Node.js & npm** (tested with Node.js `v24.22.0` and npm `11.19.1`)

Install backend dependencies:
```powershell
cd backend
npm install
```

---

## 11. Building the C++ Engine

From inside the `engine/` directory:
```powershell
cd engine
mingw32-make
```

This runs:
```text
g++ -std=c++1z -O2 -Wall -Wextra -Iinclude src/main.cpp src/fs_ops.cpp src/sha256.cpp src/scanner.cpp src/analyzer.cpp src/synchronizer.cpp -o build/syncflow_engine.exe -static -static-libgcc -static-libstdc++ -lshell32
```

To rebuild from scratch:
```powershell
cd engine
mingw32-make clean
mingw32-make
```

> **Note on MinGW GCC 6.3.0**: Because GCC 6.3.0 does not ship C++17 `<filesystem>`, the engine compiles with `-std=c++1z` and implements OS file operations directly over Unicode Win32 APIs (`FindFirstFileW`, `CreateFileW`, `ReadFile`, `WriteFile`, `GetFullPathNameW`, `DeleteFileW`).

---

## 12. Starting the Backend & Dashboard

```powershell
cd backend
npm start
```

The Express server binds to `http://127.0.0.1:3000` (override port with the `PORT` environment variable). Open `http://127.0.0.1:3000` in your browser.

---

## 13. API Endpoint Documentation

| Method | Endpoint | Purpose | Request / Query | Response |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Backend & C++ engine status | — | `200 { ok, service, engineAvailable, activeJobId, timestamp }` |
| `GET` | `/api/browse` | Safe directory browser | `?path=<dir>` (defaults to home) | `200 { ok, currentPath, parentPath, shortcuts, directories }` |
| `POST` | `/api/browse/mkdir` | Create subfolder in allowed path | `{ parentPath, folderName }` | `200 { ok, createdPath }` |
| `POST` | `/api/validate-paths` | Canonicalize & validate src/dst | `{ srcPath, dstPath }` | `200 { ok, srcCanonical, dstCanonical }` |
| `POST` | `/api/scan` | Read-only diff preview | `{ srcPath, dstPath }` | `200 { ok, srcRoot, dstRoot, stats, dirsToCreate, warnings, items }` |
| `POST` | `/api/sync` | Start synchronization job | `{ srcPath, dstPath, confirmDelete, acknowledgedDeleteCount }` | `202 { ok, jobId, confirmDelete }` or `409` if busy |
| `GET` | `/api/progress/:jobId` | Stream live progress (SSE) | `:jobId` path param | `text/event-stream` (`start`, `progress`, `complete`, `error`) |
| `GET` | `/api/logs` | Retrieve recent activity logs | `?limit=50` (max `200`) | `200 { ok, logs }` |
| `DELETE` | `/api/logs` | Clear persisted activity logs | — | `200 { ok }` |

---

## 14. Testing Instructions & Verified Cases

Run all automated engine, backend, and end-to-end test scripts from the repository root:

```powershell
node tests/engine/test_phase1.js
node tests/engine/test_phase2.js
node tests/engine/test_phase3.js
node tests/engine/test_sync_comprehensive.js
node tests/backend/run_tests.js
node tests/test_e2e.js
```

All six automated Node.js test scripts and headless Chrome UI verification passed on the final codebase. Full test breakdowns and observed outputs are documented in [docs/TESTING.md](docs/TESTING.md).

---

## 15. Safety Features & Current Limitations

### Safety Features
- **No silent deletions**: `confirmDelete` defaults to `false`; both the Express API (`acknowledgedDeleteCount` required) and C++ CLI (`--confirm-delete` required) enforce explicit confirmation.
- **No shell injection**: Node.js invokes `syncflow_engine.exe` exclusively via `child_process.spawn` with argument arrays.
- **Path & access guards**: Blocks drive roots, Windows OS folders (`C:\Windows`, `C:\Program Files`, `C:\Program Files (x86)`, `C:\ProgramData`, `$Recycle.Bin`, `System Volume Information`, `Recovery`), `C:\Users` root and other users' profile trees, identical/nested Source-Destination pairs, `..` traversal, and symlinks/reparse points.
- **Single active job lock**: Prevents concurrent overlapping sync runs (`409 Conflict`).

### Current Limitations
- **Local Windows one-way sync only**: Synchronizes `Source -> Destination` on local filesystems; two-way sync, conflict resolution, and cloud storage are not implemented.
- **No mid-job cancellation**: Once a sync job starts, it runs to completion; cancellation/pause is not implemented.
- **Always-hash comparison**: `analyze_diff` hashes equal-sized files for strict accuracy (`hash_all = true`), which prioritizes correctness over skipping unchanged large files by timestamp alone.
- **Windows-specific OS backend**: `fs_ops.cpp` and `pathValidator.js` target Windows paths and Win32 APIs.

---

## 16. Screenshots

### Desktop Dashboard (Validated Paths, Scan Stats & Live Status)
![SyncFlow Desktop Scan](docs/screenshots/dashboard_desktop_scan.png)

### File Comparison Preview & Activity Logs
![File Comparison Table](docs/screenshots/dashboard_comparison_table.png)

### Deletion Preview & Confirmation Modal
![Deletion Confirmation Modal](docs/screenshots/dashboard_delete_modal.png)

### Live Synchronization Complete (SSE Progress & Verified Counts)
![Synchronization Complete](docs/screenshots/dashboard_sync_complete.png)

### Post-Sync Table & Audit History
![Activity Logs](docs/screenshots/dashboard_activity_logs.png)

### Responsive Mobile Layout (`390×844`)
![Mobile Layout](docs/screenshots/dashboard_mobile.png)
