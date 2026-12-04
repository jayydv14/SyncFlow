#include "analyzer.hpp"
#include "fs_ops.hpp"
#include "scanner.hpp"
#include "sha256.hpp"

#include <unordered_map>
#include <unordered_set>

namespace syncflow {

DiffPlan analyze_diff(const std::string& src_dir,
                      const std::string& dst_dir,
                      bool hash_all) {
    DiffPlan plan;

    std::string src_canon;
    std::string dst_canon;
    std::string val_err;
    if (!fs_ops::validate_sync_paths(src_dir, dst_dir, true, src_canon, dst_canon, val_err)) {
        plan.ok = false;
        plan.error = val_err;
        return plan;
    }

    plan.src_root = src_canon;
    plan.dst_root = dst_canon;

    ScanResult src_scan = scan_directory(src_canon);
    if (!src_scan.ok) {
        plan.ok = false;
        plan.error = src_scan.error;
        return plan;
    }

    ScanResult dst_scan = scan_directory(dst_canon);
    if (!dst_scan.ok) {
        plan.ok = false;
        plan.error = dst_scan.error;
        return plan;
    }

    plan.warnings.insert(plan.warnings.end(), src_scan.warnings.begin(), src_scan.warnings.end());
    plan.warnings.insert(plan.warnings.end(), dst_scan.warnings.begin(), dst_scan.warnings.end());

    // Identify folders in Source that do not yet exist in Destination
    std::unordered_set<std::string> dst_dirs(dst_scan.directories.begin(), dst_scan.directories.end());
    for (const auto& d : src_scan.directories) {
        if (dst_dirs.find(d) == dst_dirs.end()) {
            plan.dirs_to_create.push_back(d);
        }
    }

    // Index destination files by normalized relative path for O(1) lookup
    std::unordered_map<std::string, const FileEntry*> dst_map;
    dst_map.reserve(dst_scan.files.size());
    for (const auto& df : dst_scan.files) {
        dst_map[df.relative_path] = &df;
    }

    std::unordered_set<std::string> seen_in_src;
    seen_in_src.reserve(src_scan.files.size());

    for (const auto& sf : src_scan.files) {
        seen_in_src.insert(sf.relative_path);
        auto it = dst_map.find(sf.relative_path);

        DiffItem item;
        item.relative_path = sf.relative_path;
        item.src_size = sf.size;
        item.src_mtime_ms = sf.mtime_ms;

        if (it == dst_map.end()) {
            item.action = SyncAction::ADDED;
            std::string hash_err;
            if (!sha256_file(sf.full_path, item.src_hash, hash_err)) {
                plan.warnings.push_back(hash_err);
            }
            ++plan.added_count;
            plan.bytes_to_transfer += sf.size;
        } else {
            const FileEntry* df = it->second;
            item.dst_size = df->size;
            item.dst_mtime_ms = df->mtime_ms;

            bool needs_hash_compare = hash_all || (sf.size == df->size && sf.mtime_ms != df->mtime_ms);
            if (sf.size != df->size) {
                item.action = SyncAction::MODIFIED;
                std::string err1, err2;
                if (!sha256_file(sf.full_path, item.src_hash, err1)) plan.warnings.push_back(err1);
                if (!sha256_file(df->full_path, item.dst_hash, err2)) plan.warnings.push_back(err2);
                ++plan.modified_count;
                plan.bytes_to_transfer += sf.size;
            } else if (needs_hash_compare) {
                std::string err1, err2;
                bool ok1 = sha256_file(sf.full_path, item.src_hash, err1);
                bool ok2 = sha256_file(df->full_path, item.dst_hash, err2);
                if (!ok1) plan.warnings.push_back(err1);
                if (!ok2) plan.warnings.push_back(err2);

                if (!ok1 || !ok2 || item.src_hash != item.dst_hash) {
                    item.action = SyncAction::MODIFIED;
                    ++plan.modified_count;
                    plan.bytes_to_transfer += sf.size;
                } else {
                    item.action = SyncAction::UNCHANGED;
                    ++plan.unchanged_count;
                }
            } else {
                item.action = SyncAction::UNCHANGED;
                ++plan.unchanged_count;
            }
        }

        plan.items.push_back(std::move(item));
    }

    // Files present only in Destination are flagged as DELETED (never removed without confirmation)
    for (const auto& df : dst_scan.files) {
        if (seen_in_src.find(df.relative_path) == seen_in_src.end()) {
            DiffItem item;
            item.action = SyncAction::DELETED;
            item.relative_path = df.relative_path;
            item.dst_size = df.size;
            item.dst_mtime_ms = df.mtime_ms;
            std::string hash_err;
            if (!sha256_file(df.full_path, item.dst_hash, hash_err)) {
                plan.warnings.push_back(hash_err);
            }
            ++plan.deleted_count;
            plan.bytes_to_delete += df.size;
            plan.items.push_back(std::move(item));
        }
    }

    plan.ok = true;
    return plan;
}

} // namespace syncflow
