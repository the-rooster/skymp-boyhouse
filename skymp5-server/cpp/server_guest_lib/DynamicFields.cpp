#include "DynamicFields.h"

#include <atomic>
#include <unordered_map>

namespace {
uint64_t NewGeneration()
{
  static std::atomic<uint64_t> next{ 1 };
  return next.fetch_add(1, std::memory_order_relaxed);
}
}

void DynamicFields::SetValueDump(const std::string& propName,
                                 const std::string& valueDump)
{
  propDumps.insert_or_assign(propName, valueDump);
  jsonCache.reset();
  generation = NewGeneration();
}

const std::string& DynamicFields::GetValueDump(
  const std::string& propName) const
{
  static const auto kNull = std::string("null");

  auto it = propDumps.find(propName);
  if (it == propDumps.end()) {
    return kNull;
  }

  return it->second;
}

const nlohmann::json& DynamicFields::GetAsJson() const
{
  if (!jsonCache.has_value()) {

    auto obj = nlohmann::json::object();

    for (auto& [key, valueDump] : propDumps) {
      obj[key] = nlohmann::json::parse(valueDump);
    }

    jsonCache = std::move(obj);
  }

  return *jsonCache;
}

DynamicFields DynamicFields::FromJson(const nlohmann::json& j)
{
  DynamicFields res;

  res.jsonCache = j;
  res.generation = NewGeneration();

  for (auto it = j.begin(); it != j.end(); ++it) {
    res.propDumps[it.key()] = it.value().dump();
  }

  return res;
}

bool operator<(const DynamicFields& r, const DynamicFields& l)
{
  return r.GetAsJson() < l.GetAsJson();
}

bool operator==(const DynamicFields& r, const DynamicFields& l)
{
  return r.GetAsJson() == l.GetAsJson();
}

bool operator!=(const DynamicFields& r, const DynamicFields& l)
{
  return !(r == l);
}
