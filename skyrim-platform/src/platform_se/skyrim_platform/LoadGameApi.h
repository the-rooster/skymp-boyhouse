#pragma once

#include "NapiHelper.h"
#include "HelgenVisualApi.h"

namespace LoadGameApi {
Napi::Value SetNativeHelgenCombatTarget(const Napi::CallbackInfo& info);
Napi::Value ResolveNativeHelgenEnemy(const Napi::CallbackInfo& info);
Napi::Value SetNativeHelgenNamingPause(const Napi::CallbackInfo& info);
Napi::Value NativeHelgenMainMenu(const Napi::CallbackInfo& info);
Napi::Value LoadGame(const Napi::CallbackInfo& info);

inline void Register(Napi::Env env, Napi::Object& exports)
{
  exports.Set("updateNativeHelgenVisuals", Napi::Function::New(env, NapiHelper::WrapCppExceptions(HelgenVisualApi::Update)));
  exports.Set("setNativeHelgenCombatTarget", Napi::Function::New(env, NapiHelper::WrapCppExceptions(SetNativeHelgenCombatTarget)));
  exports.Set("resolveNativeHelgenEnemy", Napi::Function::New(env, NapiHelper::WrapCppExceptions(ResolveNativeHelgenEnemy)));
  exports.Set("setNativeHelgenNamingPause", Napi::Function::New(env, NapiHelper::WrapCppExceptions(SetNativeHelgenNamingPause)));
  exports.Set("nativeHelgenMainMenu", Napi::Function::New(env, NapiHelper::WrapCppExceptions(NativeHelgenMainMenu)));
  exports.Set(
    "loadGame",
    Napi::Function::New(env, NapiHelper::WrapCppExceptions(LoadGame)));
}
}
