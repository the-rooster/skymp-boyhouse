#pragma once
#include <cstdint>
#include <memory>
#include <optional>
#include <string>

class MpActor;
class MpForm;

namespace CampaignMarkerRead {
// An off-frame marker has only logical identity and visibility here. A saved
// private row takes precedence over its unmodified placed-record default.
struct Observation
{
  std::string identity;
  std::shared_ptr<const MpForm> copy;
  uint64_t epoch;
  bool disabled;
  bool operator==(const Observation&) const = default;
};

std::optional<Observation> Inspect(MpActor& owner, uint32_t original);
bool ReadDisabled(MpActor& actor, uint32_t original);
}
