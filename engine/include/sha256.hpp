#ifndef SYNCFLOW_SHA256_HPP
#define SYNCFLOW_SHA256_HPP

#include <cstddef>
#include <cstdint>
#include <string>

namespace syncflow {

/**
 * Self-contained FIPS 180-4 SHA-256 cryptographic hasher.
 * Supports streaming/chunked updates so large files can be hashed
 * in fixed-size memory buffers.
 */
class Sha256 {
public:
    Sha256();

    void update(const std::uint8_t* data, std::size_t length);
    void update(const char* data, std::size_t length);
    std::string finalize();

private:
    void transform(const std::uint8_t block[64]);

    std::uint32_t state_[8];
    std::uint64_t bit_count_;
    std::uint8_t buffer_[64];
    std::size_t buffer_len_;
};

/**
 * Computes the SHA-256 hex digest of an in-memory string.
 */
std::string sha256_string(const std::string& input);

/**
 * Computes the SHA-256 hex digest of a file using 64 KB chunked reads.
 * Returns true on success; sets error_msg on failure.
 */
bool sha256_file(const std::string& utf8_path, std::string& out_hex, std::string& error_msg);

} // namespace syncflow

#endif // SYNCFLOW_SHA256_HPP
