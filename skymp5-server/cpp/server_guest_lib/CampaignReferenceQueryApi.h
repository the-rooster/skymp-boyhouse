#pragma once
#include "papyrus-vm/VirtualMachine.h"
#include <functional>
#include <optional>

class MpActor;
class FormDesc;

// Read-only queries for the isolated campaign VM. Physical operations require
// the owner or a bound copy in the current phase. GetLinkedRef also supports
// the logical identity of a passive off-frame marker. All reads are tracked.
class CampaignReferenceQueryApi
{
public:
  using FormId = std::function<uint32_t(const VarValue&)>;
  using Resolve = std::function<std::shared_ptr<IGameObject>(uint32_t)>;

  // A winning interior CELL has no worldspace. An exterior CELL inherits
  // its containing WRLD, while an actor stored in a WRLD already names it.
  static std::optional<uint32_t> GetWorldSpace(MpActor& actor,
                                               const FormDesc& frame);

  // GetDistance requires one shared coordinate frame. GetParentCell requires
  // an authoritative CELL descriptor; a WRLD descriptor alone cannot identify
  // an exterior CELL. Both unsupported cases throw instead of inventing data.
  static void Register(VirtualMachine& vm, MpActor& actor, FormId formId,
                       Resolve resolve);
};
