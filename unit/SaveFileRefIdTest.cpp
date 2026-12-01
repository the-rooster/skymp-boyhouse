#include "savefile/SFStructure.h"
#include <catch2/catch_all.hpp>
#include <limits>

TEST_CASE("Appending save FormIDs preserves prior references", "[SaveFileRefId]")
{
  SaveFile_::SaveFile save{};
  for (uint32_t id = 0; id < 255; ++id)
    save.formIDArray.push_back(0x12345600 + id);
  save.formIDArrayCount = 255;
  save.fileLocationTable.unknownTable3Offset = 12000;
  auto expected = save.formIDArray;

  const auto ref = SaveFile_::RefID::CreateRefId(save, 0x0100abcd);
  expected.push_back(0x0100abcd);
  REQUIRE(save.formIDArray == expected);
  REQUIRE(save.formIDArrayCount == 256);
  REQUIRE(save.fileLocationTable.unknownTable3Offset == 12004);
  REQUIRE(ref.byte0 == 0);
  REQUIRE(ref.byte1 == 1);
  REQUIRE(ref.byte2 == 0);
}

TEST_CASE("Invalid save FormID appends preserve all fields", "[SaveFileRefId]")
{
  SaveFile_::SaveFile save{};
  SECTION("Count differs from the parsed entries")
  {
    save.formIDArrayCount = 1;
  }
  SECTION("The last supported index is valid and the next one is rejected")
  {
    save.formIDArray.resize(65534);
    save.formIDArrayCount = 65534;
    const auto ref = SaveFile_::RefID::CreateRefId(save, 0x12345678);
    REQUIRE(ref.byte0 == 0);
    REQUIRE(ref.byte1 == 255);
    REQUIRE(ref.byte2 == 255);
  }
  SECTION("The following table offset would wrap")
  {
    save.fileLocationTable.unknownTable3Offset =
      std::numeric_limits<uint32_t>::max() - 3;
  }

  const auto entries = save.formIDArray;
  const auto count = save.formIDArrayCount;
  const auto offset = save.fileLocationTable.unknownTable3Offset;
  REQUIRE_THROWS(SaveFile_::RefID::CreateRefId(save, 0xabcdef));
  REQUIRE(save.formIDArray == entries);
  REQUIRE(save.formIDArrayCount == count);
  REQUIRE(save.fileLocationTable.unknownTable3Offset == offset);
}
