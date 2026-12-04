#include "fs_ops.hpp"

#include <algorithm>
#include <cctype>
#include <fstream>
#include <sstream>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <shellapi.h>
#endif

namespace syncflow {
namespace fs_ops {

namespace {

std::string to_lower_ascii(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    return s;
}

std::string trim_trailing_slashes(std::string s) {
    while (s.size() > 1 && (s.back() == '\\' || s.back() == '/')) {
        // Keep "C:\" root slash intact
        if (s.size() == 3 && s[1] == ':' && (s[2] == '\\' || s[2] == '/')) {
            break;
        }
        s.pop_back();
    }
    return s;
}

#ifdef _WIN32

std::wstring utf8_to_wide(const std::string& utf8) {
    if (utf8.empty()) return std::wstring();
    int len = MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), static_cast<int>(utf8.size()), nullptr, 0);
    if (len <= 0) return std::wstring();
    std::wstring wide(static_cast<std::size_t>(len), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), static_cast<int>(utf8.size()), &wide[0], len);
    return wide;
}

std::string wide_to_utf8(const std::wstring& wide) {
    if (wide.empty()) return std::string();
    int len = WideCharToMultiByte(CP_UTF8, 0, wide.c_str(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
    if (len <= 0) return std::string();
    std::string utf8(static_cast<std::size_t>(len), '\0');
    WideCharToMultiByte(CP_UTF8, 0, wide.c_str(), static_cast<int>(wide.size()), &utf8[0], len, nullptr, nullptr);
    return utf8;
}

std::string format_win32_error(DWORD err_code) {
    LPWSTR buf = nullptr;
    DWORD chars = FormatMessageW(
        FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
        nullptr,
        err_code,
        MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
        reinterpret_cast<LPWSTR>(&buf),
        0,
        nullptr);
    std::string msg = "Win32 error " + std::to_string(err_code);
    if (chars > 0 && buf != nullptr) {
        std::wstring w(buf, chars);
        while (!w.empty() && (w.back() == L'\r' || w.back() == L'\n')) {
            w.pop_back();
        }
        msg = wide_to_utf8(w);
        LocalFree(buf);
    }
    return msg;
}

std::int64_t filetime_to_unix_ms(const FILETIME& ft) {
    // 100-ns intervals between 1601-01-01 and 1970-01-01
    constexpr std::uint64_t kEpochDiff = 116444736000000000ULL;
    std::uint64_t ticks = (static_cast<std::uint64_t>(ft.dwHighDateTime) << 32) |
                           static_cast<std::uint64_t>(ft.dwLowDateTime);
    if (ticks < kEpochDiff) return 0;
    return static_cast<std::int64_t>((ticks - kEpochDiff) / 10000ULL);
}

#endif

} // namespace

bool path_exists(const std::string& utf8_path) {
#ifdef _WIN32
    std::wstring w = utf8_to_wide(utf8_path);
    DWORD attrs = GetFileAttributesW(w.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES;
#else
    return false;
#endif
}

bool is_directory(const std::string& utf8_path) {
#ifdef _WIN32
    std::wstring w = utf8_to_wide(utf8_path);
    DWORD attrs = GetFileAttributesW(w.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) return false;
    return (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0;
#else
    return false;
#endif
}

bool is_regular_file(const std::string& utf8_path) {
#ifdef _WIN32
    std::wstring w = utf8_to_wide(utf8_path);
    DWORD attrs = GetFileAttributesW(w.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) return false;
    return (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0;
#else
    return false;
#endif
}

std::string canonicalize_path(const std::string& utf8_path) {
#ifdef _WIN32
    if (utf8_path.empty()) return "";
    std::wstring w = utf8_to_wide(utf8_path);
    DWORD needed = GetFullPathNameW(w.c_str(), 0, nullptr, nullptr);
    if (needed == 0) return utf8_path;
    std::wstring full(needed, L'\0');
    DWORD written = GetFullPathNameW(w.c_str(), needed, &full[0], nullptr);
    if (written == 0) return utf8_path;
    full.resize(written);
    return trim_trailing_slashes(wide_to_utf8(full));
#else
    return trim_trailing_slashes(utf8_path);
#endif
}

std::string join_path(const std::string& base, const std::string& relative) {
    if (base.empty()) return relative;
    if (relative.empty()) return base;

    std::string b = base;
    while (!b.empty() && (b.back() == '\\' || b.back() == '/')) {
        b.pop_back();
    }

    std::string r = relative;
#ifdef _WIN32
    std::replace(r.begin(), r.end(), '/', '\\');
    while (!r.empty() && r.front() == '\\') {
        r.erase(r.begin());
    }
    return b + "\\" + r;
#else
    std::replace(r.begin(), r.end(), '\\', '/');
    while (!r.empty() && r.front() == '/') {
        r.erase(r.begin());
    }
    return b + "/" + r;
#endif
}

std::string normalize_relative_path(const std::string& rel) {
    std::string out = rel;
    std::replace(out.begin(), out.end(), '\\', '/');
    while (!out.empty() && out.front() == '/') {
        out.erase(out.begin());
    }
    while (!out.empty() && out.back() == '/') {
        out.pop_back();
    }
    return out;
}

bool list_directory(const std::string& utf8_dir,
                    std::vector<RawDirEntry>& out_entries,
                    std::string& error_msg) {
    out_entries.clear();
#ifdef _WIN32
    std::string clean_dir = trim_trailing_slashes(utf8_dir);
    std::string pattern = (clean_dir.size() == 3 && clean_dir[1] == ':')
                              ? (clean_dir + "*")
                              : (clean_dir + "\\*");
    std::wstring wpattern = utf8_to_wide(pattern);

    WIN32_FIND_DATAW ffd;
    HANDLE hFind = FindFirstFileW(wpattern.c_str(), &ffd);
    if (hFind == INVALID_HANDLE_VALUE) {
        DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND || err == ERROR_NO_MORE_FILES) {
            return true;
        }
        error_msg = format_win32_error(err);
        return false;
    }

    do {
        std::wstring wname(ffd.cFileName);
        if (wname == L"." || wname == L"..") {
            continue;
        }
        RawDirEntry entry;
        entry.name = wide_to_utf8(wname);
        entry.is_directory = (ffd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
        entry.is_symlink = (ffd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
        entry.size = (static_cast<std::uint64_t>(ffd.nFileSizeHigh) << 32) |
                      static_cast<std::uint64_t>(ffd.nFileSizeLow);
        entry.mtime_ms = filetime_to_unix_ms(ffd.ftLastWriteTime);
        out_entries.push_back(entry);
    } while (FindNextFileW(hFind, &ffd) != 0);

    DWORD last_err = GetLastError();
    FindClose(hFind);
    if (last_err != ERROR_NO_MORE_FILES) {
        error_msg = format_win32_error(last_err);
        return false;
    }
    return true;
#else
    error_msg = "Unsupported platform";
    return false;
#endif
}

bool create_directories(const std::string& utf8_dir, std::string& error_msg) {
    if (utf8_dir.empty()) {
        error_msg = "Directory path is empty";
        return false;
    }
    std::string canonical = canonicalize_path(utf8_dir);
    if (is_directory(canonical)) {
        return true;
    }
    if (path_exists(canonical)) {
        error_msg = "A file already exists at directory path: " + canonical;
        return false;
    }

#ifdef _WIN32
    // Walk segments and create parent directories step by step
    std::string current;
    std::size_t idx = 0;
    if (canonical.size() >= 3 && canonical[1] == ':' && (canonical[2] == '\\' || canonical[2] == '/')) {
        current = canonical.substr(0, 3);
        idx = 3;
    }

    while (idx <= canonical.size()) {
        std::size_t next = canonical.find_first_of("\\/", idx);
        std::string segment = (next == std::string::npos)
                                  ? canonical.substr(idx)
                                  : canonical.substr(idx, next - idx);
        if (!segment.empty()) {
            if (!current.empty() && current.back() != '\\' && current.back() != '/') {
                current += "\\";
            }
            current += segment;
            if (!is_directory(current)) {
                std::wstring wcur = utf8_to_wide(current);
                if (!CreateDirectoryW(wcur.c_str(), nullptr)) {
                    DWORD err = GetLastError();
                    if (err != ERROR_ALREADY_EXISTS) {
                        error_msg = "Failed to create directory '" + current + "': " + format_win32_error(err);
                        return false;
                    }
                }
            }
        }
        if (next == std::string::npos) break;
        idx = next + 1;
    }
    return true;
#else
    error_msg = "Unsupported platform";
    return false;
#endif
}

bool copy_file_bytes(const std::string& src_path,
                     const std::string& dst_path,
                     std::string& error_msg) {
#ifdef _WIN32
    // Extract parent directory and ensure it exists
    std::size_t slash_pos = dst_path.find_last_of("\\/");
    if (slash_pos != std::string::npos) {
        std::string parent_dir = dst_path.substr(0, slash_pos);
        if (!create_directories(parent_dir, error_msg)) {
            return false;
        }
    }

    std::wstring wsrc = utf8_to_wide(src_path);
    std::wstring wdst = utf8_to_wide(dst_path);

    // Clear read-only attribute on destination if overwriting
    DWORD dst_attrs = GetFileAttributesW(wdst.c_str());
    if (dst_attrs != INVALID_FILE_ATTRIBUTES && (dst_attrs & FILE_ATTRIBUTE_READONLY)) {
        SetFileAttributesW(wdst.c_str(), dst_attrs & ~FILE_ATTRIBUTE_READONLY);
    }

    // Stream copy in 64 KB chunks using standard C++ / Win32 CreateFileW for large file support
    HANDLE hSrc = CreateFileW(wsrc.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr,
                              OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
    if (hSrc == INVALID_HANDLE_VALUE) {
        error_msg = "Cannot open source file '" + src_path + "': " + format_win32_error(GetLastError());
        return false;
    }

    HANDLE hDst = CreateFileW(wdst.c_str(), GENERIC_WRITE, 0, nullptr,
                              CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (hDst == INVALID_HANDLE_VALUE) {
        DWORD err = GetLastError();
        CloseHandle(hSrc);
        error_msg = "Cannot open destination file '" + dst_path + "': " + format_win32_error(err);
        return false;
    }

    constexpr DWORD kBufSize = 65536;
    std::vector<char> buffer(kBufSize);
    DWORD bytes_read = 0;
    bool ok = true;

    while (ReadFile(hSrc, buffer.data(), kBufSize, &bytes_read, nullptr)) {
        if (bytes_read == 0) break;
        DWORD total_written = 0;
        while (total_written < bytes_read) {
            DWORD bytes_written = 0;
            if (!WriteFile(hDst, buffer.data() + total_written, bytes_read - total_written, &bytes_written, nullptr)) {
                error_msg = "Write failed for '" + dst_path + "': " + format_win32_error(GetLastError());
                ok = false;
                break;
            }
            total_written += bytes_written;
        }
        if (!ok) break;
    }

    if (ok && GetLastError() != ERROR_SUCCESS && bytes_read != 0) {
        error_msg = "Read failed for '" + src_path + "': " + format_win32_error(GetLastError());
        ok = false;
    }

    // Preserve source last-write timestamp on destination
    if (ok) {
        FILETIME ft_create, ft_access, ft_write;
        if (GetFileTime(hSrc, &ft_create, &ft_access, &ft_write)) {
            SetFileTime(hDst, nullptr, nullptr, &ft_write);
        }
    }

    CloseHandle(hDst);
    CloseHandle(hSrc);
    return ok;
#else
    error_msg = "Unsupported platform";
    return false;
#endif
}

bool delete_file(const std::string& utf8_path, std::string& error_msg) {
#ifdef _WIN32
    std::wstring w = utf8_to_wide(utf8_path);
    DWORD attrs = GetFileAttributesW(w.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) {
        error_msg = "File does not exist: " + utf8_path;
        return false;
    }
    if (attrs & FILE_ATTRIBUTE_DIRECTORY) {
        error_msg = "Refusing to delete directory via delete_file: " + utf8_path;
        return false;
    }
    if (attrs & FILE_ATTRIBUTE_READONLY) {
        SetFileAttributesW(w.c_str(), attrs & ~FILE_ATTRIBUTE_READONLY);
    }
    if (!DeleteFileW(w.c_str())) {
        error_msg = "Failed to delete '" + utf8_path + "': " + format_win32_error(GetLastError());
        return false;
    }
    return true;
#else
    error_msg = "Unsupported platform";
    return false;
#endif
}

bool remove_empty_dir(const std::string& utf8_path, std::string& error_msg) {
#ifdef _WIN32
    std::wstring w = utf8_to_wide(utf8_path);
    if (!RemoveDirectoryW(w.c_str())) {
        error_msg = "Failed to remove directory '" + utf8_path + "': " + format_win32_error(GetLastError());
        return false;
    }
    return true;
#else
    error_msg = "Unsupported platform";
    return false;
#endif
}

bool is_safe_relative_path(const std::string& rel_path) {
    if (rel_path.empty()) return false;
    if (rel_path.find(':') != std::string::npos) return false;
    if (rel_path.front() == '/' || rel_path.front() == '\\') return false;

    std::string norm = normalize_relative_path(rel_path);
    std::stringstream ss(norm);
    std::string token;
    while (std::getline(ss, token, '/')) {
        if (token.empty() || token == "." || token == "..") {
            return false;
        }
    }
    return true;
}

bool is_protected_system_path(const std::string& canonical_path) {
    if (canonical_path.empty()) return true;
    std::string low = to_lower_ascii(canonical_path);
    std::replace(low.begin(), low.end(), '/', '\\');
    low = trim_trailing_slashes(low);

    // Block drive roots like "c:\" or "d:\"
    if (low.size() == 3 && low[1] == ':' && low[2] == '\\') {
        return true;
    }
    if (low.size() == 2 && low[1] == ':') {
        return true;
    }

    // Block critical Windows system directories and their direct roots
    const std::vector<std::string> blocked_prefixes = {
        "c:\\windows",
        "c:\\program files",
        "c:\\program files (x86)",
        "c:\\programdata",
        "c:\\system volume information",
        "c:\\$recycle.bin",
        "c:\\recovery"
    };

    for (const auto& prefix : blocked_prefixes) {
        if (low == prefix || low.rfind(prefix + "\\", 0) == 0) {
            return true;
        }
    }
    return false;
}

bool is_same_or_nested_path(const std::string& path_a, const std::string& path_b) {
    std::string a = to_lower_ascii(trim_trailing_slashes(canonicalize_path(path_a)));
    std::string b = to_lower_ascii(trim_trailing_slashes(canonicalize_path(path_b)));
    std::replace(a.begin(), a.end(), '/', '\\');
    std::replace(b.begin(), b.end(), '/', '\\');

    if (a.empty() || b.empty()) return false;
    if (a == b) return true;
    if (a.size() < b.size() && b.rfind(a + "\\", 0) == 0) return true;
    if (b.size() < a.size() && a.rfind(b + "\\", 0) == 0) return true;
    return false;
}

bool validate_sync_paths(const std::string& src_path,
                         const std::string& dst_path,
                         bool require_dst_exists,
                         std::string& out_src_canonical,
                         std::string& out_dst_canonical,
                         std::string& error_msg) {
    if (src_path.empty() || dst_path.empty()) {
        error_msg = "Source and destination paths must not be empty.";
        return false;
    }

    out_src_canonical = canonicalize_path(src_path);
    out_dst_canonical = canonicalize_path(dst_path);

    if (is_protected_system_path(out_src_canonical)) {
        error_msg = "Access denied: source path points to a protected system directory or drive root.";
        return false;
    }
    if (is_protected_system_path(out_dst_canonical)) {
        error_msg = "Access denied: destination path points to a protected system directory or drive root.";
        return false;
    }
    if (!is_directory(out_src_canonical)) {
        error_msg = "Source directory does not exist or is not a directory: " + out_src_canonical;
        return false;
    }
    if (require_dst_exists && !is_directory(out_dst_canonical)) {
        error_msg = "Destination directory does not exist or is not a directory: " + out_dst_canonical;
        return false;
    }
    if (path_exists(out_dst_canonical) && !is_directory(out_dst_canonical)) {
        error_msg = "Destination path exists and is a file, not a directory: " + out_dst_canonical;
        return false;
    }
    if (is_same_or_nested_path(out_src_canonical, out_dst_canonical)) {
        error_msg = "Source and destination cannot be identical or nested inside one another.";
        return false;
    }

    return true;
}

std::vector<std::string> get_utf8_args(int argc, char* argv[]) {
    std::vector<std::string> result;
#ifdef _WIN32
    int wargc = 0;
    LPWSTR* wargv = CommandLineToArgvW(GetCommandLineW(), &wargc);
    if (wargv != nullptr) {
        result.reserve(static_cast<std::size_t>(wargc));
        for (int i = 0; i < wargc; ++i) {
            result.push_back(wide_to_utf8(std::wstring(wargv[i])));
        }
        LocalFree(wargv);
        return result;
    }
#endif
    result.reserve(static_cast<std::size_t>(argc));
    for (int i = 0; i < argc; ++i) {
        result.emplace_back(argv[i]);
    }
    return result;
}

} // namespace fs_ops
} // namespace syncflow
