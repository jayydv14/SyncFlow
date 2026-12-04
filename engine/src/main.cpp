#include "analyzer.hpp"
#include "fs_ops.hpp"
#include "json_writer.hpp"
#include "scanner.hpp"
#include "sha256.hpp"
#include "synchronizer.hpp"

#include <algorithm>
#include <iostream>
#include <string>
#include <vector>

using namespace syncflow;

namespace {

void print_usage() {
    std::cout << "SyncFlow Engine\n"
              << "Usage:\n"
              << "  syncflow_engine scan-dir <directory>\n"
              << "  syncflow_engine hash <file>\n"
              << "  syncflow_engine scan --src <source_dir> --dst <dest_dir>\n"
              << "  syncflow_engine sync --src <source_dir> --dst <dest_dir> [--confirm-delete]\n";
}

std::string get_flag_value(const std::vector<std::string>& args, const std::string& flag) {
    for (std::size_t i = 0; i + 1 < args.size(); ++i) {
        if (args[i] == flag) {
            return args[i + 1];
        }
    }
    return "";
}

bool has_flag(const std::vector<std::string>& args, const std::string& flag) {
    return std::find(args.begin(), args.end(), flag) != args.end();
}

int handle_scan_dir(const std::string& dir_path) {
    std::string canonical = fs_ops::canonicalize_path(dir_path);
    if (fs_ops::is_protected_system_path(canonical)) {
        std::cout << "{\"ok\":false,\"error\":"
                  << json_str("Access denied: protected system path.") << "}\n";
        return 1;
    }

    ScanResult res = scan_directory(canonical);
    if (!res.ok) {
        std::cout << "{\"ok\":false,\"error\":" << json_str(res.error) << "}\n";
        return 1;
    }

    std::cout << "{"
              << "\"ok\":true,"
              << "\"root\":" << json_str(res.root_path) << ","
              << "\"fileCount\":" << res.files.size() << ","
              << "\"dirCount\":" << res.directories.size() << ","
              << "\"totalBytes\":" << res.total_bytes << ","
              << "\"skippedSymlinks\":" << res.skipped_symlinks << ","
              << "\"directories\":[";
    for (std::size_t i = 0; i < res.directories.size(); ++i) {
        if (i > 0) std::cout << ",";
        std::cout << json_str(res.directories[i]);
    }
    std::cout << "],\"files\":[";
    for (std::size_t i = 0; i < res.files.size(); ++i) {
        if (i > 0) std::cout << ",";
        const auto& f = res.files[i];
        std::cout << "{"
                  << "\"relativePath\":" << json_str(f.relative_path) << ","
                  << "\"size\":" << f.size << ","
                  << "\"mtimeMs\":" << f.mtime_ms
                  << "}";
    }
    std::cout << "]}\n";
    return 0;
}

int handle_hash(const std::string& file_path) {
    std::string canonical = fs_ops::canonicalize_path(file_path);
    std::string hex;
    std::string err;
    if (!sha256_file(canonical, hex, err)) {
        std::cout << "{\"ok\":false,\"error\":" << json_str(err) << "}\n";
        return 1;
    }
    std::cout << "{\"ok\":true,\"path\":" << json_str(canonical)
              << ",\"sha256\":" << json_str(hex) << "}\n";
    return 0;
}

int handle_scan(const std::string& src_dir, const std::string& dst_dir) {
    DiffPlan plan = analyze_diff(src_dir, dst_dir, true);
    if (!plan.ok) {
        std::cout << "{\"ok\":false,\"error\":" << json_str(plan.error) << "}\n";
        return 1;
    }

    std::cout << "{"
              << "\"ok\":true,"
              << "\"srcRoot\":" << json_str(plan.src_root) << ","
              << "\"dstRoot\":" << json_str(plan.dst_root) << ","
              << "\"stats\":{"
              << "\"totalFiles\":" << plan.items.size() << ","
              << "\"added\":" << plan.added_count << ","
              << "\"modified\":" << plan.modified_count << ","
              << "\"deleted\":" << plan.deleted_count << ","
              << "\"unchanged\":" << plan.unchanged_count << ","
              << "\"dirsToCreate\":" << plan.dirs_to_create.size() << ","
              << "\"bytesToTransfer\":" << plan.bytes_to_transfer << ","
              << "\"bytesToDelete\":" << plan.bytes_to_delete
              << "},"
              << "\"dirsToCreate\":[";
    for (std::size_t i = 0; i < plan.dirs_to_create.size(); ++i) {
        if (i > 0) std::cout << ",";
        std::cout << json_str(plan.dirs_to_create[i]);
    }
    std::cout << "],\"warnings\":[";
    for (std::size_t i = 0; i < plan.warnings.size(); ++i) {
        if (i > 0) std::cout << ",";
        std::cout << json_str(plan.warnings[i]);
    }
    std::cout << "],\"items\":[";
    for (std::size_t i = 0; i < plan.items.size(); ++i) {
        if (i > 0) std::cout << ",";
        const auto& it = plan.items[i];
        std::cout << "{"
                  << "\"action\":" << json_str(action_to_string(it.action)) << ","
                  << "\"relativePath\":" << json_str(it.relative_path) << ","
                  << "\"srcSize\":" << it.src_size << ","
                  << "\"dstSize\":" << it.dst_size << ","
                  << "\"srcMtimeMs\":" << it.src_mtime_ms << ","
                  << "\"dstMtimeMs\":" << it.dst_mtime_ms << ","
                  << "\"srcHash\":" << json_str(it.src_hash) << ","
                  << "\"dstHash\":" << json_str(it.dst_hash)
                  << "}";
    }
    std::cout << "]}\n";
    return 0;
}

int handle_sync(const std::string& src_dir, const std::string& dst_dir, bool confirm_delete) {
    SyncOptions opts;
    opts.confirm_delete = confirm_delete;
    opts.verify_sha256 = true;
    SyncSummary summary = run_synchronization(src_dir, dst_dir, opts);
    return summary.ok ? 0 : 1;
}

} // namespace

int main(int argc, char* argv[]) {
    std::vector<std::string> args = fs_ops::get_utf8_args(argc, argv);
    if (args.size() < 2) {
        print_usage();
        return 1;
    }

    const std::string& cmd = args[1];
    if (cmd == "scan-dir" && args.size() >= 3) {
        return handle_scan_dir(args[2]);
    }
    if (cmd == "hash" && args.size() >= 3) {
        return handle_hash(args[2]);
    }
    if (cmd == "scan") {
        std::string src = get_flag_value(args, "--src");
        std::string dst = get_flag_value(args, "--dst");
        if (src.empty() || dst.empty()) {
            std::cout << "{\"ok\":false,\"error\":\"Missing --src or --dst flag.\"}\n";
            return 1;
        }
        return handle_scan(src, dst);
    }
    if (cmd == "sync") {
        std::string src = get_flag_value(args, "--src");
        std::string dst = get_flag_value(args, "--dst");
        if (src.empty() || dst.empty()) {
            std::cout << "{\"type\":\"error\",\"error\":\"Missing --src or --dst flag.\"}\n";
            return 1;
        }
        bool confirm_delete = has_flag(args, "--confirm-delete");
        return handle_sync(src, dst, confirm_delete);
    }

    print_usage();
    return 1;
}
