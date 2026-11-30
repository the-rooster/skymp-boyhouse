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

Napi::Value ObjectReferenceApi::GetPlayerDialogueResponse(
  const Napi::CallbackInfo& info)
{
  const auto speakerId = NapiHelper::ExtractUInt32(info[0], "speaker");
  const auto handle = NapiHelper::ExtractUInt32(info[1], "speakerHandle");
  const auto topicId = NapiHelper::ExtractUInt32(info[2], "topic");
  const auto infoId = NapiHelper::ExtractUInt32(info[3], "info");
  auto* speaker = RE::TESForm::LookupByID<RE::Actor>(speakerId);
  auto* topic = RE::TESForm::LookupByID<RE::TESTopic>(topicId);
  auto* line = RE::TESForm::LookupByID<RE::TESTopicInfo>(infoId);
  if (!speaker || speaker->IsDeleted() || !handle ||
      speaker->GetHandle().native_handle() != handle || !topic || !line ||
      line->parentTopic != topic || !topic->ownerQuest || line->dataInfo)
    throw std::runtime_error("Invalid local player dialogue response");
  // Read the localized response list. Do not Say or Activate the actor:
  // either can enter local dialogue processing and run its INFO fragment.
  const auto dialogue = line->GetDialogueData(speaker);
  auto result = Napi::Array::New(info.Env());
  uint32_t i = 0;
  for (const auto* reply : dialogue.responses) {
    if (!reply || !reply->text.c_str() || !*reply->text.c_str() ||
        reply->text.size() > 8192 || i >= 64)
      throw std::runtime_error("Invalid localized player response");
    result.Set(i++, Napi::String::New(info.Env(), reply->text.c_str()));
  }
  if (!i)
    throw std::runtime_error("Missing localized player response");
  return result;
}
