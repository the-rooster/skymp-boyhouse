#include "LocationalDataUtils.h"
#include "NiPoint3.h"
#include "libespm/Browser.h"
#include "libespm/Combiner.h"
#include <catch2/catch_all.hpp>
#include <limits>

namespace {
using Bytes = std::string;
template <class T>
Bytes BytesOf(T value)
{
  return { reinterpret_cast<const char*>(&value), sizeof(T) };
}
Bytes Field(const char* tag, const Bytes& value)
{
  return Bytes(tag, 4) + BytesOf(static_cast<uint16_t>(value.size())) + value;
}
Bytes Record(const char* tag, uint32_t id, const Bytes& fields = {})
{
  return Bytes(tag, 4) + BytesOf(static_cast<uint32_t>(fields.size())) +
    BytesOf(uint32_t{ 0 }) + BytesOf(id) + Bytes(8, '\0') + fields;
}
Bytes Group(uint32_t label, espm::GroupType type, const Bytes& children)
{
  return Bytes("GRUP") + BytesOf(static_cast<uint32_t>(24 + children.size())) +
    BytesOf(label) + BytesOf(type) + Bytes(8, '\0') + children;
}
Bytes Coord(int32_t x)
{
  return Field("XCLC", BytesOf(x) + BytesOf(int32_t{ 0 }));
}
}

TEST_CASE("Physical cells reject ambiguous grids and never select storage cells",
          "[ExteriorDialogue][ExteriorCellLookup]")
{
  // Two distinct records claim grid 3. A malformed record claims both 4
  // and 5. The ordinary zero-grid CELL and the world storage CELL coexist.
  const auto data = Field("DATA", Bytes(1, '\0'));
  const auto cells = Record("CELL", 10, data + Coord(0)) +
    Record("CELL", 11, data + Coord(3)) + Record("CELL", 12, data + Coord(3)) +
    Record("CELL", 13, data + Coord(4) + Coord(5)) +
    Record("CELL", 14, data + Field("XCLC", "x") + Coord(6));
  const auto world = Group(1, espm::GroupType::WORLD_CHILDREN,
    Record("CELL", 2, data + Coord(0)) +
      Group(0, espm::GroupType::EXTERIOR_CELL_BLOCK,
        Group(0, espm::GroupType::EXTERIOR_CELL_SUBBLOCK, cells)));
  const auto file = Record("TES4", 0) + Record("WRLD", 1) + world;
  espm::Browser source(file.data(), file.size());
  espm::Combiner combine;
  combine.AddSource(&source, "PhysicalCells.esm");
  const auto browser = combine.Combine();
  const auto resolve = [&](uint32_t frame, float x) {
    return LocationalDataUtils::GetCellAt(*browser, frame, { x, 0, 0 },
                                          browser->GetCache());
  };
  for (const auto frame : { 1, 2, 10 }) {
    const auto result = resolve(frame, 0);
    REQUIRE_FALSE(result.interior);
    REQUIRE(result.cell.rec->GetId() == 10);
  }
  for (float x : { 4096.f, 3 * 4096.f, 4 * 4096.f, 5 * 4096.f, 6 * 4096.f,
                   std::numeric_limits<float>::infinity(),
                   std::numeric_limits<float>::quiet_NaN() })
    REQUIRE_THROWS_AS(resolve(1, x), std::invalid_argument);
}
