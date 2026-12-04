#ifndef SYNCFLOW_ANALYZER_HPP
#define SYNCFLOW_ANALYZER_HPP

#include <cstdint>
#include <string>
#include <vector>

namespace syncflow {

enum class SyncAction {
    ADDED,
    MODIFIED,
    DELETED,
    UNCHANGED
};

inline std::string action_to_string(SyncAction action) {
    switch (action) {
        case SyncAction::ADDED:     return "ADDED";
        case SyncAction::MODIFIED:  return "MODIFIED";
        case SyncAction::DELETED:   return "DELETED";
        case SyncAction::UNCHANGED: return "UNCHANGED";
    }
    return "UNKNOWN";
}

struct DiffItem {
    SyncAction action = SyncAction::UNCHANGED;
    std::string relative_path;
    std::uint64_t src_size = 0;
    std::uint64_t dst_size = 0;
    std::int64_t src_mtime_ms = 0;
    std::int64_t dst_mtime_ms = 0;
    std::string src_hash;
    std::string dst_hash;
};

struct DiffPlan {
    std::string src_root;
    std::string dst_root;
    std::vector<std::string> dirs_to_create;
    std::vector<DiffItem> items;
    std::size_t added_count = 0;
    std::size_t modified_count = 0;
    std::size_t deleted_count = 0;
    std::size_t unchanged_count = 0;
    std::uint64_t bytes_to_transfer = 0;
    std::uint64_t bytes_to_delete = 0;
    std::vector<std::string> warnings;
    bool ok = false;
    std::string error;
};

/**
 * Compares Source and Destination directories and builds a one-way DiffPlan.
 * Uses SHA-256 verification so even same-size edits are accurately detected.
 */
DiffPlan analyze_diff(const std::string& src_dir,
                      const std::string& dst_dir,
                      bool hash_all = true);

} // namespace syncflow

#endif // SYNCFLOW_ANALYZER_HPP
