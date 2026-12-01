#include "ObjectReferenceApi.h"

#include "NullPointerException.h"

#include <cmath>

namespace {
RE::TESObjectREFR* GetArgObjectReference(const Napi::Value& arg)
{
  auto formId = NapiHelper::ExtractUInt32(arg, "refrFormId");
  auto refr = RE::TESForm::LookupByID<RE::TESObjectREFR>(formId);

  if (!refr) {
    throw NullPointerException("refr");
  }

  return refr;
}
}

Napi::Value ObjectReferenceApi::SetCollision(const Napi::CallbackInfo& info)
{
  auto refr = GetArgObjectReference(info[0]);
  refr->SetCollision(NapiHelper::ExtractBoolean(info[1], "collision"));
  return info.Env().Undefined();
}

Napi::Value ObjectReferenceApi::GetReferenceHandle(
  const Napi::CallbackInfo& info)
{
  const auto formId = NapiHelper::ExtractUInt32(info[0], "refrFormId");
  auto refr = RE::TESForm::LookupByID<RE::TESObjectREFR>(formId);
  // Unlike FormID (or base ID), the engine handle includes the lifetime's age.
  // Callers must additionally invalidate identities when loading another save.
  const auto handle =
    refr && !refr->IsDeleted() ? refr->GetHandle().native_handle() : 0;
  return Napi::Number::New(info.Env(), handle);
}

// Papyrus ModActorValue does not change combat selection for several MQ101
// actors. Set the process flag used by Ignore Combat packages on the *copy*.
// The caller retains the previous bit for this verified actor lifetime.
Napi::Value ObjectReferenceApi::SetCarriageIgnoreCombat(const Napi::CallbackInfo& info)
{
  const auto id = NapiHelper::ExtractUInt32(info[0], "refrFormId");
  const auto handle = NapiHelper::ExtractUInt32(info[1], "handle");
  const bool ignore = NapiHelper::ExtractBoolean(info[2], "ignore");
  auto actor = id >= 0xff000000 ? RE::TESForm::LookupByID<RE::Actor>(id) : nullptr;
  if (!REL::Module::IsAE() || REL::Module::get().version() != REL::Version(1, 7, 104, 0) ||
      !actor || actor->IsDeleted() || !handle || actor->GetHandle().native_handle() != handle ||
      actor->IsPlayerRef() || !actor->GetActorBase())
    return info.Env().Undefined();
  switch (actor->GetActorBase()->GetFormID()) {
    case 0xB9E1D: case 0x47CBA: case 0xF778F: case 0xCD6BD: case 0x1098A1:
    case 0xCD6BC: case 0x4679A: case 0x2BF9D: case 0x1414D:
      break;
    default:
      return info.Env().Undefined();
  }
  auto process = actor->GetActorRuntimeData().currentProcess;
  if (!process)
    return info.Env().Undefined();
  const bool previous = process->ignoringCombat;
  process->ignoringCombat = ignore;
  if (ignore && actor->IsInCombat())
    actor->StopCombat();
  return Napi::Boolean::New(info.Env(), previous);
}

// Papyrus exposes SetRestrained as a reference-local operation, but no
// matching getter. Only the private Ralof and Ulfric doubles need this lease.
Napi::Value ObjectReferenceApi::GetCarriageRestrained(const Napi::CallbackInfo& info)
{
  const auto id = NapiHelper::ExtractUInt32(info[0], "refrFormId");
  const auto handle = NapiHelper::ExtractUInt32(info[1], "handle");
  auto* actor = id >= 0xff000000 ? RE::TESForm::LookupByID<RE::Actor>(id) : nullptr;
  if (!REL::Module::IsAE() || REL::Module::get().version() != REL::Version(1, 7, 104, 0) ||
      !actor || actor->IsDeleted() || actor->IsPlayerRef() || !handle ||
      actor->GetHandle().native_handle() != handle || !actor->GetActorBase())
    return info.Env().Undefined();
  const auto base = actor->GetActorBase()->GetFormID();
  if (base != 0x2BF9D && base != 0x1414D)
    return info.Env().Undefined();
  const auto state = actor->AsActorState()->GetLifeState();
  if (state != RE::ACTOR_LIFE_STATE::kAlive && state != RE::ACTOR_LIFE_STATE::kRestrained)
    return info.Env().Undefined();
  return Napi::Boolean::New(info.Env(), state == RE::ACTOR_LIFE_STATE::kRestrained);
}

Napi::Value ObjectReferenceApi::SetSceneActorYaw(const Napi::CallbackInfo& info)
{
  const auto id = NapiHelper::ExtractUInt32(info[0], "refrFormId");
  const auto handle = NapiHelper::ExtractUInt32(info[1], "handle");
  const auto degrees = NapiHelper::ExtractDouble(info[2], "degrees");
  auto actor = id >= 0xff000000 ? RE::TESForm::LookupByID<RE::Actor>(id) : nullptr;
  if (!actor || !handle || actor->GetHandle().native_handle() != handle ||
      actor->IsDeleted() || !actor->Get3D() || !std::isfinite(degrees) ||
      degrees < 0 || degrees >= 360)
    return Napi::Boolean::New(info.Env(), false);

  // This engine operation changes only actor heading, in radians. A latent
  // SetAngle or MoveTo would race cleanup or replay a stale position.
  constexpr double degreesToRadians = 0.017453292519943295;
  actor->SetRotationZ(static_cast<float>(degrees * degreesToRadians));
  return Napi::Boolean::New(info.Env(), true);
}

namespace {
Napi::Value ReadPlayerDialogueResponse(const Napi::CallbackInfo& info,
                                       bool shared)
{
  const auto speakerId = NapiHelper::ExtractUInt32(info[0], "speaker");
  const auto handle = NapiHelper::ExtractUInt32(info[1], "speakerHandle");
  const auto topicId = NapiHelper::ExtractUInt32(info[2], "topic");
  const auto infoId = NapiHelper::ExtractUInt32(info[3], "info");
  if (info.Length() != (shared ? 6 : 4))
    throw std::runtime_error("Incomplete local shared response identity");
  const auto sourceId =
    shared ? NapiHelper::ExtractUInt32(info[4], "responseInfo") : 0;
  const auto lines =
    shared ? NapiHelper::ExtractUInt32(info[5], "responseCount") : 0;
  auto* speaker = RE::TESForm::LookupByID<RE::Actor>(speakerId);
  auto* topic = RE::TESForm::LookupByID<RE::TESTopic>(topicId);
  auto* line = RE::TESForm::LookupByID<RE::TESTopicInfo>(infoId);
  if (!speaker || speaker->IsDeleted() || !handle ||
      speaker->GetHandle().native_handle() != handle || !topic || !line ||
      line->parentTopic != topic || !topic->ownerQuest)
    throw std::runtime_error("Invalid local player dialogue response");
  // Read the localized response list. Do not Say or Activate the actor:
  // either can enter local dialogue processing and run its INFO fragment.
  auto* source =
    shared ? RE::TESForm::LookupByID<RE::TESTopicInfo>(sourceId) : line;
  if ((shared &&
       (!source || source == line || source != line->dataInfo ||
        source->dataInfo || !source->parentTopic ||
        !source->parentTopic->ownerQuest || !lines || lines > 64)) ||
      (!shared && line->dataInfo))
    throw std::runtime_error(
      "Local dialogue source differs from the owning INFO");
  // Preserve the original choice's quest and topic for text replacement. Only
  // the INFO supplying the authored response list may come from another quest.
  const RE::DialogueItem dialogue(topic->ownerQuest, topic, source, speaker);
  auto result = Napi::Array::New(info.Env());
  uint32_t i = 0;
  for (const auto* reply : dialogue.responses) {
    if (!reply || !reply->text.c_str() || !*reply->text.c_str() ||
        reply->text.size() > 8192 || i >= 64)
      throw std::runtime_error("Invalid localized player response");
    result.Set(i++, Napi::String::New(info.Env(), reply->text.c_str()));
  }
  if (!i || (shared && i != lines))
    throw std::runtime_error(
      "Missing or mismatched localized player response");
  return result;
}

}

Napi::Value ObjectReferenceApi::GetPlayerDialogueResponse(
  const Napi::CallbackInfo& info)
{
  return ReadPlayerDialogueResponse(info, false);
}

Napi::Value ObjectReferenceApi::GetSharedPlayerDialogueResponse(
  const Napi::CallbackInfo& info)
{
  return ReadPlayerDialogueResponse(info, true);
}
