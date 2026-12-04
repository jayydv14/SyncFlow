#ifndef SYNCFLOW_SCANNER_HPP
#define SYNCFLOW_SCANNER_HPP

#include <cstdint>
#include <string>
#include <vector>

namespace syncflow {

/**
 * Represents a scanned file with OS metadata.
 */
struct FileEntry {
    std::string relative_path; // Portable '/' separated path relative to root
    std::string full_path;     // Canonical absolute OS path
    std::uint64_t size = 0;    // File size in bytes
    std::int64_t mtime_ms = 0; // Last modification time (Unix epoch ms)
};

/**
 * Aggregated result of recursively scanning a directory tree.
 */
struct ScanResult {
    std::string root_path;
    std::vector<FileEntry> files;
    std::vector<std::string> directories; // Relative paths of all subfolders
    std::uint64_t total_bytes = 0;
    std::uint64_t skipped_symlinks = 0;
    std::vector<std::string> warnings;
    bool ok = false;
    std::string error;
};

/**
 * Recursively scans root_dir, collecting files, subfolders, sizes, and timestamps.
 * Skips symlinks/reparse points to avoid directory cycles or path escapes.
 */
ScanResult scan_directory(const std::string& root_dir);

} // namespace syncflow

#endif // SYNCFLOW_SCANNER_HPP
