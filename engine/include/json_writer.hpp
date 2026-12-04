#ifndef SYNCFLOW_JSON_WRITER_HPP
#define SYNCFLOW_JSON_WRITER_HPP

#include <cstdint>
#include <iomanip>
#include <sstream>
#include <string>

namespace syncflow {

/**
 * Escapes a UTF-8 string so it can be safely embedded inside a JSON string literal.
 */
inline std::string escape_json(const std::string& input) {
    std::ostringstream oss;
    for (unsigned char c : input) {
        switch (c) {
            case '"':  oss << "\\\""; break;
            case '\\': oss << "\\\\"; break;
            case '\b': oss << "\\b";  break;
            case '\f': oss << "\\f";  break;
            case '\n': oss << "\\n";  break;
            case '\r': oss << "\\r";  break;
            case '\t': oss << "\\t";  break;
            default:
                if (c < 0x20) {
                    oss << "\\u"
                        << std::hex << std::setw(4) << std::setfill('0')
                        << static_cast<int>(c)
                        << std::dec;
                } else {
                    oss << static_cast<char>(c);
                }
                break;
        }
    }
    return oss.str();
}

/**
 * Wraps and escapes a string as a JSON string token: "value".
 */
inline std::string json_str(const std::string& input) {
    return "\"" + escape_json(input) + "\"";
}

} // namespace syncflow

#endif // SYNCFLOW_JSON_WRITER_HPP
