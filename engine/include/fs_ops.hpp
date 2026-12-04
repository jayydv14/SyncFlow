#ifndef SYNCFLOW_FS_OPS_HPP
#define SYNCFLOW_FS_OPS_HPP

#include <cstdint>
#include <string>
#include <vector>

namespace syncflow {

/**
 * Lightweight metadata for a single filesystem object returned by OS directory APIs.
 */
struct RawDirEntry {
    std::string name;
    bool is_directory = false;
    bool is_symlink = false;
    std::uint64_t size = 0;
    std::int64_t mtime_ms = 0;
};

/**
 * OS-level filesystem operations abstraction.
 * Uses C++17 <filesystem> when available, and falls back cleanly to Win32 OS APIs
 * on older MinGW toolchains (e.g. GCC 6.3.0) so behavior stays consistent.
 */
namespace fs_ops {

bool path_exists(const std::string& utf8_path);
bool is_directory(const std::string& utf8_path);
bool is_regular_file(const std::string& utf8_path);

/**
 * Resolves a path to its normalized absolute canonical form.
 */
std::string canonicalize_path(const std::string& utf8_path);

/**
 * Joins a base path and a relative segment using the platform separator.
 */
std::string join_path(const std::string& base, const std::string& relative);

/**
 * Converts backslashes to forward slashes for portable relative path keys.
 */
std::string normalize_relative_path(const std::string& rel);

/**
 * Lists immediate children of a directory (excluding "." and "..").
 * Returns true on success; populates error_msg on failure (e.g. Access Denied).
 */
bool list_directory(const std::string& utf8_dir,
                    std::vector<RawDirEntry>& out_entries,
                    std::string& error_msg);

/**
 * Recursively creates directories if they do not exist.
 */
bool create_directories(const std::string& utf8_dir, std::string& error_msg);

/**
 * Copies a single file from src to dst, creating parent directories if needed.
 */
bool copy_file_bytes(const std::string& src_path,
                     const std::string& dst_path,
                     std::string& error_msg);

/**
 * Deletes a single file (never a directory) safely.
 */
bool delete_file(const std::string& utf8_path, std::string& error_msg);

/**
 * Removes an empty directory safely.
 */
bool remove_empty_dir(const std::string& utf8_path, std::string& error_msg);

/**
 * Validates that a relative path contains no ".." traversal or drive prefixes.
 */
bool is_safe_relative_path(const std::string& rel_path);

/**
 * Checks whether a canonical path points to a protected OS root/system directory.
 */
bool is_protected_system_path(const std::string& canonical_path);

/**
 * Returns true if candidate_child is identical to or nested inside parent_dir.
 */
bool is_same_or_nested_path(const std::string& path_a, const std::string& path_b);

/**
 * Validates a source/destination pair against all safety rules.
 */
bool validate_sync_paths(const std::string& src_path,
                         const std::string& dst_path,
                         bool require_dst_exists,
                         std::string& out_src_canonical,
                         std::string& out_dst_canonical,
                         std::string& error_msg);

/**
 * Reads UTF-8 command-line arguments on Windows via GetCommandLineW.
 */
std::vector<std::string> get_utf8_args(int argc, char* argv[]);

} // namespace fs_ops
} // namespace syncflow

#endif // SYNCFLOW_FS_OPS_HPP
