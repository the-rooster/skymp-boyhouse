#include "savefile/SSECheckpoint.h"
#include <catch2/catch_all.hpp>
#include <cstring>
#include <sstream>

TEST_CASE("A torn Helgen save is not selected over the previous checkpoint",
          "[savefile]")
{
  std::string image("TESV_SAVEGAME");
  auto append = [&](const auto value) {
    image.append(reinterpret_cast<const char*>(&value), sizeof(value));
  };
  append(uint32_t{14}); // SSE header containing version, dimensions, compression
  append(uint32_t{12});
  append(uint32_t{3});
  append(uint32_t{1});
  append(uint16_t{2});
  image.resize(image.size() + 12); // 4-byte pixels
  const auto body = image.size();
  auto complete = [&] {
    std::istringstream input(image);
    return SaveFile_::IsCompleteSseSave(input);
  };
  SECTION("Compressed save") {
    append(uint32_t{68});
    append(uint32_t{36});
    image.append(36, 'x');
    REQUIRE(complete());
    image.pop_back();
    REQUIRE_FALSE(complete());
    image.resize(body - 1);
    REQUIRE_FALSE(complete());
  }
  SECTION("Plain save") {
    image[29] = 0; // compression field
    append(uint8_t{78});  // form version
    append(uint32_t{1});  // plugin block size
    append(uint8_t{0});
    const auto table = image.size();
    const uint32_t tail = static_cast<uint32_t>(table + 100);
    image.resize(tail);
    std::memcpy(image.data() + table + 4, &tail, sizeof(tail));
    append(uint32_t{4});
    append(uint32_t{0});
    REQUIRE(complete());
    image.pop_back();
    REQUIRE_FALSE(complete());
  }
  SECTION("Invalid dimensions or another file") {
    image[21] = -1;
    REQUIRE_FALSE(complete());
    image[0] = 'X';
    REQUIRE_FALSE(complete());
  }
}
