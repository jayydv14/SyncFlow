#ifndef SYNCFLOW_SYNCHRONIZER_HPP
#define SYNCFLOW_SYNCHRONIZER_HPP

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace syncflow {

struct SyncOptions {
    bool confirm_delete = false; // Must explicitly be true before any deletion occurs
    bool verify_sha256 = true;   // Re-hash destination file after copy to guarantee integrity
};

struct SyncSummary {
    bool ok = false;
    std::size_t copied = 0;
    std::size_t updated = 0;
    std::size_t deleted = 0;
    std::size_t skipped_deletes = 0;
    std::size_t unchanged = 0;
    std::size_t verified = 0;
    std::size_t failed = 0;
    std::size_t dirs_created = 0;
    std::uint64_t bytes_copied = 0;
    std::vector<std::string> errors;
};

/**
 * Executes a one-way synchronization from src_dir to dst_dir,
 * streaming NDJSON progress events to stdout for IPC with the Node.js backend.
 */
SyncSummary run_synchronization(const std::string& src_dir,
                                const std::string& dst_dir,
                                const SyncOptions& options);

} // namespace syncflow

#endif // SYNCFLOW_SYNCHRONIZER_HPP
