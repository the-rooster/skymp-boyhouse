#pragma once

#include <cstdint>
#include <istream>
#include <string_view>

namespace SaveFile_ {

// SKSE format 1 stores a count of plugins followed by plugin blocks. Each
// block contains typed, versioned records. The declared lengths have to end
// at both the plugin boundary and EOF before the co-save can be recovered.
inline bool IsCompleteSkseCoSave(std::istream& stream)
{
  stream.seekg(0, std::ios::end);
  const auto size = static_cast<std::streamoff>(stream.tellg());
  if (size < 20) return false;
  stream.seekg(0);
  char magic[4]{};
  uint32_t header[4]{};
  stream.read(magic, sizeof(magic));
  stream.read(reinterpret_cast<char*>(header), sizeof(header));
  if (!stream || std::string_view(magic, 4) != "SKSE" || header[0] != 1)
    return false;

  std::streamoff offset = 20;
  for (uint32_t i = 0; i < header[3]; ++i) {
    uint32_t plugin[3]{};
    stream.read(reinterpret_cast<char*>(plugin), sizeof(plugin));
    offset += sizeof(plugin);
    if (!stream || plugin[2] > size - offset) return false;
    const auto end = offset + plugin[2];
    for (uint32_t j = 0; j < plugin[1]; ++j) {
      uint32_t record[3]{};
      stream.read(reinterpret_cast<char*>(record), sizeof(record));
      offset += sizeof(record);
      if (!stream || record[2] > end - offset) return false;
      offset += record[2];
      stream.seekg(offset);
    }
    if (!stream || offset != end) return false;
  }
  return offset == size;
}

// Use the complete SSE save envelope. A crash during a save can leave the new
// slot newer than the last successful one while its payload is truncated.
inline bool IsCompleteSseSave(std::istream& stream)
{
  stream.seekg(0, std::ios::end);
  if (!stream) return false;
  const auto size = static_cast<std::streamoff>(stream.tellg());
  stream.seekg(0);
  char magic[13]{};
  stream.read(magic, sizeof(magic));
  auto read32 = [&] {
    uint32_t value = 0;
    stream.read(reinterpret_cast<char*>(&value), sizeof(value));
    return value;
  };
  const auto header = read32();
  if (!stream || std::string_view(magic, 13) != "TESV_SAVEGAME" ||
      read32() != 12 || header < 14 || header > size - 17) return false;
  stream.seekg(17LL + header - 10);
  const auto width = read32();
  const auto height = read32();
  uint16_t compression{};
  stream.read(reinterpret_cast<char*>(&compression), sizeof(compression));
  const int64_t start = 17LL + header;
  if (!stream || size <= start || (width && height > (size-start)/4/width))
    return false;
  const auto body = start + 4LL * width * height;
  stream.seekg(body);
  if (compression == 1 || compression == 2) {
    const auto unpacked = read32();
    const auto packed = read32();
    return stream && unpacked && packed && body + 8 + packed == size;
  }
  if (compression != 0) return false;
  // Plain saves store the final table's offset in the file location table.
  stream.get(); // form version
  const auto plugins = read32();
  stream.seekg(body + 5 + plugins + 4); // second uint32 in location table
  const auto tail = read32();
  if (!stream || tail < body + 5 + plugins + 100 || tail > size - 4) return false;
  stream.seekg(tail);
  const auto length = read32();
  return stream && int64_t(tail) + 4 + length == size;
}

}
