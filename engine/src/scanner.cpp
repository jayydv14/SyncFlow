#include "scanner.hpp"
#include "fs_ops.hpp"

#include <algorithm>
#include <stack>
#include <utility>

namespace syncflow {

ScanResult scan_directory(const std::string& root_dir) {
    ScanResult result;
    std::string canonical_root = fs_ops::canonicalize_path(root_dir);
    result.root_path = canonical_root;

    if (!fs_ops::is_directory(canonical_root)) {
        result.ok = false;
        result.error = "Directory does not exist or is inaccessible: " + canonical_root;
        return result;
    }

    // Iterative DFS stack: (absolute_dir_path, relative_dir_path)
    std::stack<std::pair<std::string, std::string>> dir_stack;
    dir_stack.push({canonical_root, ""});

    while (!dir_stack.empty()) {
        auto current = dir_stack.top();
        dir_stack.pop();

        const std::string& current_abs = current.first;
        const std::string& current_rel = current.second;

        std::vector<RawDirEntry> entries;
        std::string list_err;
        if (!fs_ops::list_directory(current_abs, entries, list_err)) {
            result.warnings.push_back("Could not read directory '" + current_abs + "': " + list_err);
            continue;
        }

        for (const auto& item : entries) {
            std::string item_rel = current_rel.empty()
                                       ? item.name
                                       : (current_rel + "/" + item.name);
            item_rel = fs_ops::normalize_relative_path(item_rel);

            if (!fs_ops::is_safe_relative_path(item_rel)) {
                result.warnings.push_back("Skipped unsafe path entry: " + item_rel);
                continue;
            }

            if (item.is_symlink) {
                ++result.skipped_symlinks;
                result.warnings.push_back("Skipped symlink/reparse point: " + item_rel);
                continue;
            }

            std::string item_abs = fs_ops::join_path(current_abs, item.name);

            if (item.is_directory) {
                result.directories.push_back(item_rel);
                dir_stack.push({item_abs, item_rel});
            } else {
                FileEntry fe;
                fe.relative_path = item_rel;
                fe.full_path = item_abs;
                fe.size = item.size;
                fe.mtime_ms = item.mtime_ms;
                result.total_bytes += fe.size;
                result.files.push_back(std::move(fe));
            }
        }
    }

    // Sort deterministically by relative path for clean diffs and tests
    std::sort(result.directories.begin(), result.directories.end());
    std::sort(result.files.begin(), result.files.end(),
              [](const FileEntry& a, const FileEntry& b) {
                  return a.relative_path < b.relative_path;
              });

    result.ok = true;
    return result;
}

} // namespace syncflow
