#include "synchronizer.hpp"
#include "analyzer.hpp"
#include "fs_ops.hpp"
#include "json_writer.hpp"
#include "scanner.hpp"
#include "sha256.hpp"

#include <algorithm>
#include <iostream>
#include <unordered_set>

namespace syncflow {

namespace {

void emit_progress(std::size_t completed,
                   std::size_t total,
                   const std::string& operation,
                   const std::string& relative_path,
                   const std::string& status,
                   const std::string& sha256,
                   std::uint64_t bytes,
                   const std::string& message) {
    int percent = (total == 0) ? 100 : static_cast<int>((completed * 100) / total);
    std::cout << "{"
              << "\"type\":\"progress\","
              << "\"completed\":" << completed << ","
              << "\"total\":" << total << ","
              << "\"percent\":" << percent << ","
              << "\"operation\":" << json_str(operation) << ","
              << "\"relativePath\":" << json_str(relative_path) << ","
              << "\"status\":" << json_str(status) << ","
              << "\"sha256\":" << json_str(sha256) << ","
              << "\"bytes\":" << bytes << ","
              << "\"message\":" << json_str(message)
              << "}\n"
              << std::flush;
}

} // namespace

SyncSummary run_synchronization(const std::string& src_dir,
                                const std::string& dst_dir,
                                const SyncOptions& options) {
    SyncSummary summary;

    DiffPlan plan = analyze_diff(src_dir, dst_dir, true);
    if (!plan.ok) {
        summary.ok = false;
        summary.errors.push_back(plan.error);
        std::cout << "{\"type\":\"error\",\"error\":" << json_str(plan.error) << "}\n" << std::flush;
        return summary;
    }

    summary.unchanged = plan.unchanged_count;

    // Count actionable operations (ADDED, MODIFIED, DELETED)
    std::vector<const DiffItem*> work_items;
    for (const auto& item : plan.items) {
        if (item.action != SyncAction::UNCHANGED) {
            work_items.push_back(&item);
        }
    }

    std::size_t total_ops = work_items.size();
    std::cout << "{"
              << "\"type\":\"start\","
              << "\"srcRoot\":" << json_str(plan.src_root) << ","
              << "\"dstRoot\":" << json_str(plan.dst_root) << ","
              << "\"totalOperations\":" << total_ops << ","
              << "\"pendingDeletes\":" << plan.deleted_count << ","
              << "\"bytesToTransfer\":" << plan.bytes_to_transfer << ","
              << "\"confirmDelete\":" << (options.confirm_delete ? "true" : "false")
              << "}\n"
              << std::flush;

    // 1. Create missing destination directories (including empty subfolders from source)
    for (const auto& rel_dir : plan.dirs_to_create) {
        if (!fs_ops::is_safe_relative_path(rel_dir)) {
            summary.errors.push_back("Blocked unsafe directory path: " + rel_dir);
            ++summary.failed;
            continue;
        }
        std::string target_dir = fs_ops::join_path(plan.dst_root, rel_dir);
        std::string err;
        if (fs_ops::create_directories(target_dir, err)) {
            ++summary.dirs_created;
        } else {
            summary.errors.push_back(err);
            ++summary.failed;
        }
    }

    // 2. Execute file operations with SHA-256 verification and strict deletion gating
    std::size_t completed = 0;
    for (const DiffItem* item : work_items) {
        ++completed;

        if (!fs_ops::is_safe_relative_path(item->relative_path)) {
            ++summary.failed;
            std::string msg = "Blocked unsafe relative path: " + item->relative_path;
            summary.errors.push_back(msg);
            emit_progress(completed, total_ops, "BLOCKED", item->relative_path, "FAILED", "", 0, msg);
            continue;
        }

        std::string src_file = fs_ops::join_path(plan.src_root, item->relative_path);
        std::string dst_file = fs_ops::join_path(plan.dst_root, item->relative_path);

        if (item->action == SyncAction::ADDED || item->action == SyncAction::MODIFIED) {
            std::string op_name = (item->action == SyncAction::ADDED) ? "COPY" : "UPDATE";
            std::string copy_err;
            if (!fs_ops::copy_file_bytes(src_file, dst_file, copy_err)) {
                ++summary.failed;
                summary.errors.push_back(copy_err);
                emit_progress(completed, total_ops, op_name, item->relative_path,
                              "FAILED", "", item->src_size, copy_err);
                continue;
            }

            std::string verified_hash = item->src_hash;
            if (options.verify_sha256) {
                std::string dst_hash;
                std::string hash_err;
                if (!sha256_file(dst_file, dst_hash, hash_err)) {
                    ++summary.failed;
                    summary.errors.push_back(hash_err);
                    emit_progress(completed, total_ops, op_name, item->relative_path,
                                  "FAILED", "", item->src_size, hash_err);
                    continue;
                }

                std::string expected_hash = item->src_hash;
                if (expected_hash.empty()) {
                    std::string src_hash_err;
                    if (!sha256_file(src_file, expected_hash, src_hash_err)) {
                        ++summary.failed;
                        summary.errors.push_back(src_hash_err);
                        emit_progress(completed, total_ops, op_name, item->relative_path,
                                      "FAILED", "", item->src_size, src_hash_err);
                        continue;
                    }
                }

                if (dst_hash != expected_hash) {
                    ++summary.failed;
                    std::string mismatch = "SHA-256 integrity mismatch after copy for " + item->relative_path;
                    summary.errors.push_back(mismatch);
                    emit_progress(completed, total_ops, op_name, item->relative_path,
                                  "FAILED", dst_hash, item->src_size, mismatch);
                    continue;
                }
                verified_hash = dst_hash;
                ++summary.verified;
            }

            if (item->action == SyncAction::ADDED) {
                ++summary.copied;
            } else {
                ++summary.updated;
            }
            summary.bytes_copied += item->src_size;

            emit_progress(completed, total_ops, op_name, item->relative_path,
                          "VERIFIED", verified_hash, item->src_size,
                          op_name == "COPY" ? "Copied and SHA-256 verified" : "Updated and SHA-256 verified");
        } else if (item->action == SyncAction::DELETED) {
            if (!options.confirm_delete) {
                ++summary.skipped_deletes;
                emit_progress(completed, total_ops, "SKIP_DELETE", item->relative_path,
                              "SKIPPED", item->dst_hash, item->dst_size,
                              "Deletion skipped (awaiting explicit user confirmation)");
                continue;
            }

            std::string del_err;
            if (!fs_ops::delete_file(dst_file, del_err)) {
                ++summary.failed;
                summary.errors.push_back(del_err);
                emit_progress(completed, total_ops, "DELETE", item->relative_path,
                              "FAILED", item->dst_hash, item->dst_size, del_err);
                continue;
            }

            ++summary.deleted;
            emit_progress(completed, total_ops, "DELETE", item->relative_path,
                          "DELETED", item->dst_hash, item->dst_size,
                          "Deleted from destination after confirmation");
        }
    }

    // 3. If deletions were confirmed, clean up destination-only directories bottom-up (only if empty)
    if (options.confirm_delete) {
        ScanResult src_after = scan_directory(plan.src_root);
        ScanResult dst_after = scan_directory(plan.dst_root);
        if (src_after.ok && dst_after.ok) {
            std::unordered_set<std::string> src_dir_set(
                src_after.directories.begin(), src_after.directories.end());

            // Sort deepest path first (by '/' count descending, then length descending)
            std::vector<std::string> dst_dirs = dst_after.directories;
            std::sort(dst_dirs.begin(), dst_dirs.end(), [](const std::string& a, const std::string& b) {
                std::size_t da = static_cast<std::size_t>(std::count(a.begin(), a.end(), '/'));
                std::size_t db = static_cast<std::size_t>(std::count(b.begin(), b.end(), '/'));
                if (da != db) return da > db;
                return a.size() > b.size();
            });

            for (const auto& d : dst_dirs) {
                if (src_dir_set.find(d) == src_dir_set.end() && fs_ops::is_safe_relative_path(d)) {
                    std::string abs_d = fs_ops::join_path(plan.dst_root, d);
                    std::string rm_err;
                    fs_ops::remove_empty_dir(abs_d, rm_err);
                }
            }
        }
    }

    summary.ok = (summary.failed == 0);

    std::cout << "{"
              << "\"type\":\"complete\","
              << "\"ok\":" << (summary.ok ? "true" : "false") << ","
              << "\"stats\":{"
              << "\"copied\":" << summary.copied << ","
              << "\"updated\":" << summary.updated << ","
              << "\"deleted\":" << summary.deleted << ","
              << "\"skippedDeletes\":" << summary.skipped_deletes << ","
              << "\"unchanged\":" << summary.unchanged << ","
              << "\"verified\":" << summary.verified << ","
              << "\"failed\":" << summary.failed << ","
              << "\"dirsCreated\":" << summary.dirs_created << ","
              << "\"bytesCopied\":" << summary.bytes_copied
              << "},\"errors\":[";
    for (std::size_t i = 0; i < summary.errors.size(); ++i) {
        if (i > 0) std::cout << ",";
        std::cout << json_str(summary.errors[i]);
    }
    std::cout << "]}\n" << std::flush;

    return summary;
}

} // namespace syncflow
