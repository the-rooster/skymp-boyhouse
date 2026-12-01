#pragma once

#include "NapiHelper.h"

namespace ObjectReferenceApi {

Napi::Value SetCarriageIgnoreCombat(const Napi::CallbackInfo& info);
Napi::Value GetCarriageRestrained(const Napi::CallbackInfo& info);
Napi::Value SetSceneActorYaw(const Napi::CallbackInfo& info);
Napi::Value SetCollision(const Napi::CallbackInfo& info);
Napi::Value GetSharedPlayerDialogueResponse(const Napi::CallbackInfo& info);
Napi::Value GetPlayerDialogueResponse(const Napi::CallbackInfo& info);
Napi::Value GetReferenceHandle(const Napi::CallbackInfo& info);

inline void Register(Napi::Env env, Napi::Object& exports)
{
  exports.Set(
    "setCollision",
    Napi::Function::New(env, NapiHelper::WrapCppExceptions(SetCollision)));
  exports.Set("setCarriageIgnoreCombat", Napi::Function::New(
    env, NapiHelper::WrapCppExceptions(SetCarriageIgnoreCombat)));
  exports.Set("getCarriageRestrained", Napi::Function::New(
    env, NapiHelper::WrapCppExceptions(GetCarriageRestrained)));
  exports.Set("setSceneActorYaw", Napi::Function::New(
    env, NapiHelper::WrapCppExceptions(SetSceneActorYaw)));
  exports.Set(
    "getPlayerDialogueResponse",
    Napi::Function::New(
      env, NapiHelper::WrapCppExceptions(GetPlayerDialogueResponse)));
  exports.Set(
    "getSharedPlayerDialogueResponse",
    Napi::Function::New(
      env, NapiHelper::WrapCppExceptions(GetSharedPlayerDialogueResponse)));
  exports.Set("getReferenceHandle",
              Napi::Function::New(
                env, NapiHelper::WrapCppExceptions(GetReferenceHandle)));
}
}
