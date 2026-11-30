#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <utility>

#include <nlohmann/json.hpp>

class DynamicFields
{
public:
  DynamicFields() = default;
  DynamicFields(const DynamicFields&) = default;
  DynamicFields& operator=(const DynamicFields&) = default;
  DynamicFields(DynamicFields&& other) noexcept { Swap(other); }
  DynamicFields& operator=(DynamicFields&& other) noexcept
  {
    Swap(other);
    return *this;
  }

  void SetValueDump(const std::string& propName, const std::string& valueDump);
  const std::string& GetValueDump(const std::string& propName) const;

  // Process-local identity of this exact field set. Copies keep the same
  // identity until changed, including across ChangeForm staging and swaps.
  uint64_t GetGeneration() const noexcept { return generation; }

  const nlohmann::json& GetAsJson() const;
  static DynamicFields FromJson(const nlohmann::json& j);

  void Swap(DynamicFields& other) noexcept
  {
    static_assert(noexcept(propDumps.swap(other.propDumps)));
    static_assert(noexcept(jsonCache.swap(other.jsonCache)));
    std::swap(generation, other.generation);
    propDumps.swap(other.propDumps);
    jsonCache.swap(other.jsonCache);
  }

  template <class F>
  void ForEachValueDump(const F& f) const
  {
    for (auto [propName, valueDump] : propDumps) {
      f(propName, valueDump);
    }
  }

  friend bool operator<(const DynamicFields& r, const DynamicFields& l);
  friend bool operator==(const DynamicFields& r, const DynamicFields& l);
  friend bool operator!=(const DynamicFields& r, const DynamicFields& l);

private:
  uint64_t generation = 0;
  std::unordered_map<std::string, std::string> propDumps;
  mutable std::optional<nlohmann::json> jsonCache;
};
