#include "CampaignReferenceFactory.h"
#include "CampaignReferenceBinding.h"
#include "ScampServer.h"
#include "HelgenProcessionInterest.h"
#include <cmath>

#include "Bot.h"
#include "CampaignVisibilityBarrier.h"
#include "ConditionsEvaluator.h"
#include "FormCallbacks.h"
#include "FormDesc.h"
#include "GamemodeApi.h"
#include "MpChangeForms.h"
#include "NapiHelper.h"
#include "NetworkingCombined.h"
#include "PacketHistoryWrapper.h"
#include "PapyrusUtils.h"
#include "QuestJournal.h"
#include "QuestScriptRuntime.h"
#include "ScampServerListener.h"
#include "condition_functions/ConditionFunctionFactory.h"
#include "formulas/DamageMultConditionalFormula.h"
#include "formulas/DamageMultFormula.h"
#include "formulas/SweetPieDamageFormula.h"
#include "formulas/SweetPieSpellDamageFormula.h"
#include "formulas/TES5DamageFormula.h"
#include "gamemode_events/DeathEvent.h"
#include "libespm/DialogueActivationPackage.h"
#include "libespm/IterateFields.h"
#include "papyrus-vm/Utils.h"
#include "property_bindings/PropertyBindingFactory.h"
#include "script_storages/ScriptStorageFactory.h"
#include <algorithm>
#include <antigo/Context.h>
#include <antigo/ExecutionData.h>
#include <antigo/ResolvedContext.h>
#include <array>
#include <cassert>
#include <cctype>
#include <database_drivers/DatabaseFactory.h>
#include <memory>
#include <napi.h>
#include <prometheus/core.h>
#include <random>
#include <save_storages/SaveStorageFactory.h>
#include <spdlog/sinks/stdout_color_sinks.h>
#include <sstream>

enum class CallType
{
  Method,
  Global
};

namespace {

constexpr size_t kMockServerIdx = 1;

std::shared_ptr<spdlog::logger>& GetLogger()
{
  static auto g_logger = spdlog::stdout_color_mt("console");
  return g_logger;
}

std::string GetPropertyAlphabet()
{
  std::string alphabet;
  for (char c = 'a'; c <= 'z'; c++) {
    alphabet += c;
  }
  for (char c = 'A'; c <= 'Z'; c++) {
    alphabet += c;
  }
  for (char c = '0'; c <= '9'; c++) {
    alphabet += c;
  }
  alphabet += '_';
  return alphabet;
}

bool StartsWith(const std::string& str, const char* prefix)
{
  return str.compare(0, strlen(prefix), prefix) == 0;
}

bool CallCampaignVisibilityHook(
  const Napi::FunctionReference& callback, uint32_t owner,
  const CampaignVisibilityBarrier::UserIds& users,
  std::optional<bool> synchronized = std::nullopt)
{
  auto env = callback.Env();
  Napi::HandleScope scope(env);
  try {
    auto ids = Napi::Array::New(env, users.size());
    for (size_t i = 0; i < users.size(); ++i)
      ids.Set(i, Napi::Number::New(env, users[i]));
    auto result = synchronized
      ? callback.Call({ Napi::Number::New(env, owner), ids,
                        Napi::Boolean::New(env, *synchronized) })
      : callback.Call({ Napi::Number::New(env, owner), ids });
    return result.IsBoolean() && result.As<Napi::Boolean>().Value();
  } catch (const Napi::Error& error) {
    // WorldState must be able to call the paired abort hook even when the
    // preparation hook throws JavaScript. Do not retain a pending JS exception
    // across that cleanup or across a committed mutation's notification.
    if (env.IsExceptionPending())
      env.GetAndClearPendingException();
    throw std::runtime_error(error.Message());
  }
}

}

Napi::FunctionReference ScampServer::constructor;

Napi::Object ScampServer::Init(Napi::Env env, Napi::Object exports)
{
  Napi::Function func = DefineClass(
    env, "ScampServer",
    { InstanceMethod("_setSelf", &ScampServer::_SetSelf),
      InstanceMethod("attachSaveStorage", &ScampServer::AttachSaveStorage),
      InstanceMethod("tick", &ScampServer::Tick),
      InstanceMethod("on", &ScampServer::On),
      InstanceMethod("createActor", &ScampServer::CreateActor),
      InstanceMethod("setUserActor", &ScampServer::SetUserActor),
      InstanceMethod("getQuestJournalStamp",
                     &ScampServer::GetQuestJournalStamp),
      InstanceMethod("getUserActor", &ScampServer::GetUserActor),
      InstanceMethod("getUserGuid", &ScampServer::GetUserGuid),
      InstanceMethod("isConnected", &ScampServer::IsConnected),
      InstanceMethod("getActorPos", &ScampServer::GetActorPos),
      InstanceMethod("getActorCellOrWorld", &ScampServer::GetActorCellOrWorld),
      InstanceMethod("getActorName", &ScampServer::GetActorName),
      InstanceMethod("destroyActor", &ScampServer::DestroyActor),
      InstanceMethod("setRaceMenuOpen", &ScampServer::SetRaceMenuOpen),
      InstanceMethod("getActorsByProfileId",
                     &ScampServer::GetActorsByProfileId),
      InstanceMethod("setEnabled", &ScampServer::SetEnabled),
      InstanceMethod("createBot", &ScampServer::CreateBot),
      InstanceMethod("getUserByActor", &ScampServer::GetUserByActor),
      InstanceMethod("getUserIp", &ScampServer::GetUserIp),
      InstanceMethod("kick", &ScampServer::Kick),
      InstanceMethod("setGameplayBlocked", &ScampServer::SetGameplayBlocked),
      InstanceMethod("importNativeHelgenCharacter", &ScampServer::ImportNativeHelgenCharacter),
      InstanceMethod("getGameplayBlocked", &ScampServer::GetGameplayBlocked),
      InstanceMethod("beginPacketEpoch", &ScampServer::BeginPacketEpoch),
      InstanceMethod("getPacketEpoch", &ScampServer::GetPacketEpoch),
      InstanceMethod("resumeCampaignActor", &ScampServer::ResumeCampaignActor),
      InstanceMethod("getQuestDialogueActivationPackages",
                     &ScampServer::GetQuestDialogueActivationPackages),
      InstanceMethod("getCampaignSceneDialoguePlan",
                     &ScampServer::GetCampaignSceneDialoguePlan),
      InstanceMethod("getCampaignSceneDialoguePlanV2",
                     &ScampServer::GetCampaignSceneDialoguePlanV2),
      InstanceMethod("setCampaignSceneFacingCapability",
                     &ScampServer::SetCampaignSceneFacingCapability),
      InstanceMethod("captureCampaignActorDialogue",
                     &ScampServer::CaptureCampaignActorDialogue),
      InstanceMethod("startCampaignActorDialogue",
                     &ScampServer::StartCampaignActorDialogue),
      InstanceMethod("playerDialogueChoices",
                     &ScampServer::PlayerDialogueChoices),
      InstanceMethod("capturePlayerDialogue",
                     &ScampServer::CapturePlayerDialogue),
      InstanceMethod("getCampaignStoryHandoff",
                     &ScampServer::GetCampaignStoryHandoff),
      InstanceMethod("acknowledgeCampaignStoryHandoff",
                     &ScampServer::AcknowledgeCampaignStoryHandoff),
      InstanceMethod("probeQuestStartup", &ScampServer::ProbeQuestStartup),
      InstanceMethod("probeActorDialogueSelection",
                     &ScampServer::ProbeActorDialogueSelection),
      InstanceMethod("getCampaignResume", &ScampServer::GetCampaignResume),
      InstanceMethod("captureCampaignResumeProjection",
                     &ScampServer::CaptureCampaignResumeProjection),
      InstanceMethod("completeCampaignResume",
                     &ScampServer::CompleteCampaignResume),
      InstanceMethod("detachCampaignActor", &ScampServer::DetachCampaignActor),
      InstanceMethod("getWorldBaseline", &ScampServer::GetWorldBaseline),
      InstanceMethod("getPersonalChangedInterior",
                     &ScampServer::GetPersonalChangedInterior),
      InstanceMethod("hasPersonalCampaignStage",
                     &ScampServer::HasPersonalCampaignStage),
      InstanceMethod("setHelgenProcessionRoster", &ScampServer::SetHelgenProcessionRoster),
      InstanceMethod("moveHelgenProcession", &ScampServer::MoveHelgenProcession),
      InstanceMethod("setCampaignDoorRouter",
                     &ScampServer::SetCampaignDoorRouter),
      InstanceMethod("setCampaignVisibilityCallbacks",
                     &ScampServer::SetCampaignVisibilityCallbacks),

      InstanceMethod("getLocalizedString", &ScampServer::GetLocalizedString),
      InstanceMethod("getServerSettings", &ScampServer::GetServerSettings),
      InstanceMethod("clear", &ScampServer::Clear),
      InstanceMethod("makeProperty", &ScampServer::MakeProperty),
      InstanceMethod("makeEventSource", &ScampServer::MakeEventSource),
      InstanceMethod("get", &ScampServer::Get),
      InstanceMethod("set", &ScampServer::Set),
      InstanceMethod("place", &ScampServer::Place),
      InstanceMethod("lookupEspmRecordById",
                     &ScampServer::LookupEspmRecordById),
      InstanceMethod("getEspmLoadOrder", &ScampServer::GetEspmLoadOrder),
      InstanceMethod("getNeighborsByPosition",
                     &ScampServer::GetNeighborsByPosition),
      InstanceMethod("getAllForms", &ScampServer::GetAllForms),
      InstanceMethod("getDescFromId", &ScampServer::GetDescFromId),
      InstanceMethod("getIdFromDesc", &ScampServer::GetIdFromDesc),
      InstanceMethod("callPapyrusFunction", &ScampServer::CallPapyrusFunction),
      InstanceMethod("registerPapyrusFunction",
                     &ScampServer::RegisterPapyrusFunction),
      InstanceMethod("sendCustomPacket", &ScampServer::SendCustomPacket),
      InstanceMethod("setPacketHistoryRecording",
                     &ScampServer::SetPacketHistoryRecording),
      InstanceMethod("getPacketHistory", &ScampServer::GetPacketHistory),
      InstanceMethod("clearPacketHistory", &ScampServer::ClearPacketHistory),
      InstanceMethod("requestPacketHistoryPlayback",
                     &ScampServer::RequestPacketHistoryPlayback),
      InstanceMethod("findFormsByPropertyValue",
                     &ScampServer::FindFormsByPropertyValue),
      InstanceMethod("getPrometheusMetrics",
                     &ScampServer::GetPrometheusMetrics),
      InstanceMethod("_sp3ListClasses", &ScampServer::SP3ListClasses),
      InstanceMethod("_sp3GetBaseClass", &ScampServer::SP3GetBaseClass),
      InstanceMethod("_sp3ListStaticFunctions",
                     &ScampServer::SP3ListStaticFunctions),
      InstanceMethod("_sp3ListMethods", &ScampServer::SP3ListMethods),
      InstanceMethod("_sp3GetFunctionImplementation",
                     &ScampServer::SP3GetFunctionImplementation),
      InstanceMethod("_sp3DynamicCast", &ScampServer::SP3DynamicCast) });
  constructor = Napi::Persistent(func);
  constructor.SuppressDestruct();
  exports.Set("ScampServer", func);

  exports.Set("writeLogs", Napi::Function::New(env, WriteLogs));
  return exports;
}

Napi::Value ScampServer::WriteLogs(const Napi::CallbackInfo& info)
{
  try {
    Napi::String logLevel = info[0].As<Napi::String>();
    Napi::String message = info[1].As<Napi::String>();

    auto messageStr = static_cast<std::string>(message);
    while (!messageStr.empty() && messageStr.back() == '\n') {
      messageStr.pop_back();
    }

    if (static_cast<std::string>(logLevel) == "info") {
      GetLogger()->info(messageStr);
    } else if (static_cast<std::string>(logLevel) == "error") {
      GetLogger()->error(messageStr);
    }
  } catch (std::exception& e) {
    // No sense to rethrow, NodeJS will unlikely be able to print this
    // exception
    GetLogger()->error("ScampServer::WriteLogs - {}", e.what());
  }
  return info.Env().Undefined();
}

ScampServer::ScampServer(const Napi::CallbackInfo& info)
  : ObjectWrap(info)
  , tickEnv(info.Env())
{
  try {
    promRegistry = std::make_shared<prometheus::Registry>();
    partOne = std::make_shared<PartOne>();
    listener = std::make_shared<ScampServerListener>(*this);
    partOne->AddListener(listener);

    std::string serverSettingsJson =
      static_cast<std::string>(info[0].As<Napi::String>());

    serverMock = std::make_shared<Networking::MockServer>();

    std::string dataDir;

    const auto& logger = GetLogger();
    partOne->AttachLogger(logger);

    auto serverSettings = nlohmann::json::parse(serverSettingsJson);

    // TODO: rework parsing with archives?
    std::string listenHost;
    if (auto it = serverSettings.find("listenHost");
        it != serverSettings.end()) {
      listenHost = it.value().get<std::string>();
    }
    uint32_t listenPort = serverSettings.at("port").get<uint32_t>();
    uint32_t maxPlayers = serverSettings.at("maxPlayers").get<uint32_t>();

    if (serverSettings.find("weaponStaminaModifiers") !=
        serverSettings.end()) {
      if (serverSettings.at("weaponStaminaModifiers").is_object()) {
        auto modifiers = serverSettings.at("weaponStaminaModifiers")
                           .get<std::unordered_map<std::string, float>>();
        if (modifiers.empty()) {
          logger->info("\"weaponStaminaModifiers field is empty. Using "
                       "default values for stamina managment instead.\"");
        } else {
          logger->info(
            "Using keywords based stamina forfeits for players attacks");
        }
        partOne->animationSystem.SetWeaponStaminaModifiers(
          std::move(modifiers));
      }
    } else {
      logger->info("\"weaponStaminaModifiers field is missing. Using "
                   "default values for stamina managment instead.\"");
    }

    if (serverSettings["logLevel"].is_string()) {
      const auto level = spdlog::level::from_str(serverSettings["logLevel"]);
      logger->set_level(level);
      spdlog::set_level(level);
      logger->info("set log level to {}",
                   spdlog::level::to_string_view(logger->level()));
    }

    if (serverSettings.find("npcEnabled") != serverSettings.end()) {
      bool enabled = serverSettings.at("npcEnabled").get<bool>();
      partOne->worldState.npcEnabled = enabled;
      if (enabled) {
        spdlog::info("NPCs are enabled");
      } else {
        spdlog::info("NPCs are disabled");
      }
    } else {
      spdlog::info(
        "npcEnabled option is not found in the server configuration file. "
        "Disabling NPCs by default");
    }

    if (serverSettings.find("npcSettings") != serverSettings.end()) {
      if (serverSettings.at("npcSettings").is_object()) {
        std::unordered_map<std::string, WorldState::NpcSettingsEntry>
          npcSettings;
        if (serverSettings.find("default") != serverSettings.end()) {
          partOne->worldState.defaultSetting.spawnInInterior =
            serverSettings.at("spawnInInterior").get<bool>();
          partOne->worldState.defaultSetting.spawnInExterior =
            serverSettings.at("spawnInExterior").get<bool>();
          partOne->worldState.defaultSetting.overriden = true;
        }
        for (const auto& field : serverSettings["npcSettings"].items()) {
          WorldState::NpcSettingsEntry entry;
          if (field.value().find("spawnInInterior") != field.value().end()) {
            entry.spawnInInterior =
              field.value().at("spawnInInterior").get<bool>();
          }
          if (field.value().find("spawnInExterior") != field.value().end()) {
            entry.spawnInExterior =
              field.value().at("spawnInExterior").get<bool>();
          }
          npcSettings[field.key()] = entry;
        }
        partOne->worldState.SetNpcSettings(std::move(npcSettings));
        spdlog::info("NPCs' settings have been loaded susccessfully");
      }
    } else {
      std::stringstream msg;
      msg << "\"npcSettings\" weren't found in the server configuration "
             "file.";
      msg << (partOne->worldState.npcEnabled
                ? "Allowing all npc by default"
                : "NPCs are disabled due to \"npcEnabled\": ")
          << std::boolalpha << partOne->worldState.npcEnabled;
      spdlog::info(msg.str());
    }

    if (serverSettings.find("enableConsoleCommandsForAll") !=
        serverSettings.end()) {
      if (serverSettings.at("enableConsoleCommandsForAll").is_boolean()) {
        bool enableConsoleCommandsForAll =
          serverSettings["enableConsoleCommandsForAll"].get<bool>();
        spdlog::info("enableConsoleCommandsForAll is explicitly set to {}",
                     enableConsoleCommandsForAll);
        partOne->worldState.SetEnableConsoleCommandsForAllSetting(
          enableConsoleCommandsForAll);
      } else {
        spdlog::error("Unexpected value of enableConsoleCommandsForAll "
                      "setting, should be true or false");
      }
    }

    partOne->worldState.isPapyrusHotReloadEnabled =
      serverSettings.count("isPapyrusHotReloadEnabled") != 0 &&
      serverSettings.at("isPapyrusHotReloadEnabled").get<bool>();
    logger->info("Hot reload is {} for Papyrus",
                 partOne->worldState.isPapyrusHotReloadEnabled ? "enabled"
                                                               : "disabled");

    if (serverSettings["dataDir"] != nullptr) {
      dataDir = serverSettings["dataDir"];
    } else {
      throw std::runtime_error("missing 'dataDir' in server-settings.json");
    }
    logger->info("Using data dir '{}'", dataDir);

    std::vector<std::filesystem::path> pluginPaths = {
      std::filesystem::path(dataDir) / "Skyrim.esm",
      std::filesystem::path(dataDir) / "Update.esm",
      std::filesystem::path(dataDir) / "Dawnguard.esm",
      std::filesystem::path(dataDir) / "HearthFires.esm",
      std::filesystem::path(dataDir) / "Dragonborn.esm"
    };
    if (serverSettings["loadOrder"].is_array()) {
      pluginPaths.clear();
      for (size_t i = 0; i < serverSettings["loadOrder"].size(); ++i) {
        std::filesystem::path loadOrderElement =
          static_cast<std::string>(serverSettings["loadOrder"][i]);
        if (loadOrderElement.is_absolute()) {
          pluginPaths.push_back(loadOrderElement);
        } else {
          pluginPaths.push_back(dataDir / loadOrderElement);
        }
      }
    }

    if (serverSettings["lang"] != nullptr) {
      logger->info("Run localization provider");
      defaultLanguage = serverSettings["lang"];
      localizationProviders[defaultLanguage] =
        std::make_shared<LocalizationProvider>(serverSettings["dataDir"],
                                               defaultLanguage);
    }

    auto espm = new espm::Loader(pluginPaths);
    std::string password = serverSettings.contains("password")
      ? std::string(kNetworkingPasswordPrefix) +
        static_cast<std::string>(serverSettings["password"])
      : std::string(kNetworkingPasswordPrefix);
    auto realServer =
      Networking::CreateServer(listenHost.c_str(), listenPort, maxPlayers,
                               password.data(), promRegistry);

    static_assert(kMockServerIdx == 1);
    server = Networking::CreateCombinedServer({ realServer, serverMock });

    partOne->SetSendTarget(server.get());

    const auto conditionFunctionMap =
      ConditionFunctionFactory::CreateConditionFunctions();
    partOne->worldState.conditionFunctionMap = conditionFunctionMap;

    auto sweetPieDamageFormulaSettings =
      serverSettings["sweetPieDamageFormulaSettings"];

    auto sweetPieSpellDamageFormulaSettings =
      serverSettings["sweetPieSpellDamageFormulaSettings"];

    auto damageMultFormulaSettings =
      serverSettings["damageMultFormulaSettings"];

    auto damageMultConditionalFormulaSettings =
      serverSettings["damageMultConditionalFormulaSettings"];

    auto conditionsEvaluatorSettings =
      serverSettings["conditionsEvaluatorSettings"];

    std::unique_ptr<IDamageFormula> formula;
    formula = std::make_unique<TES5DamageFormula>();
    formula = std::make_unique<DamageMultFormula>(std::move(formula),
                                                  damageMultFormulaSettings);
    formula = std::make_unique<SweetPieDamageFormula>(
      std::move(formula), sweetPieDamageFormulaSettings);
    formula = std::make_unique<SweetPieSpellDamageFormula>(
      std::move(formula), sweetPieSpellDamageFormulaSettings);
    formula = std::make_unique<DamageMultConditionalFormula>(
      std::move(formula), damageMultConditionalFormulaSettings,
      conditionsEvaluatorSettings,
      std::make_shared<ConditionFunctionMap>(conditionFunctionMap));
    partOne->SetDamageFormula(std::move(formula));

    partOne->worldState.AttachScriptStorage(
      ScriptStorageFactory::Create(serverSettings));

    partOne->AttachEspm(espm);
    const auto campaign = serverSettings.find("boyhouseInstances");
    if (campaign != serverSettings.end() && campaign->is_object() &&
        campaign->value("experimental", false) &&
        campaign->contains("newGameQuests")) {
      const auto& selection = campaign->at("newGameQuests");
      const bool allSupported = selection == "all-supported";
      std::optional<std::vector<std::string>> requested;
      if (!allSupported)
        requested = selection.get<std::vector<std::string>>();
      if (allSupported || !requested->empty()) {
        newGameStarts = QuestNewGameStarts::Prepare(
          partOne->worldState, pluginPaths, dataDir,
          serverSettings.value("archives", std::vector<std::string>{}),
          std::move(requested));
        if (allSupported)
          logger->info("Excluded {} original new-game registrations",
                       newGameStarts->Skipped().size());
        else
          for (const auto& [key, reason] : newGameStarts->Skipped())
            logger->warn("Skipping new-game quest {}: {}", key, reason);
        logger->info(
          "Prepared {} original new-game quests for fresh campaigns",
          newGameStarts->Started().size() + newGameStarts->WithStartupStage().size());
      }
    }
    partOne->animationSystem.Init(&partOne->worldState);

    if (conditionsEvaluatorSettings.is_object()) {
      partOne->worldState.conditionsEvaluatorSettings =
        ConditionsEvaluatorSettings::FromJson(conditionsEvaluatorSettings);
    }

    this->serverSettings = serverSettings;
    this->logger = logger;

    auto reloot = serverSettings["reloot"];
    for (auto it = reloot.begin(); it != reloot.end(); ++it) {
      std::string recordType = it.key();
      auto timeMs = static_cast<uint64_t>(it.value());
      auto time = std::chrono::milliseconds(1) * timeMs;
      partOne->worldState.SetRelootTime(recordType, time);
      logger->info("'{}' will be relooted every {} ms", recordType, timeMs);
    }

    auto it = serverSettings.find("forbiddenReloot");
    if (it != serverSettings.end() && (*it).is_array()) {
      partOne->worldState.SetForbiddenRelootTypes(
        (*it).get<std::set<std::string>>());
    }

    if (auto it = serverSettings.find("serverKey");
        it != serverSettings.end()) {
      auto serverKey = it.value();
      partOne->SetPrivateKey(serverKey["alias"].get<std::string>(),
                             serverKey["private"].get<std::string>());
    }

    if (auto it = serverSettings.find("enableGamemodeDataUpdatesBroadcast");
        it != serverSettings.end()) {
      bool enableBroadcast = it.value().get<bool>();
      partOne->EnableGamemodeDataUpdatesBroadcast(enableBroadcast);
    }

    auto res =
      NapiHelper::RunScript(Env(),
                            "let require = global.require || "
                            "global.process.mainModule.constructor._load; let "
                            "Emitter = require('events'); new Emitter");

    emitter = Napi::Persistent(res.As<Napi::Object>());
    emit = Napi::Persistent(emitter.Value().Get("emit").As<Napi::Function>());
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
}

Napi::Value ScampServer::_SetSelf(const Napi::CallbackInfo& info)
{
  try {
    auto self = info[0].As<Napi::Object>();
    auto persistent = Napi::Persistent(self);
    this->self = std::move(persistent);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::AttachSaveStorage(const Napi::CallbackInfo& info)
{
  try {
    auto db = DatabaseFactory::Create(serverSettings, logger);
    auto saveStorage =
      Viet::SaveStorageFactory::Create<MpChangeForm, FormDesc>(db, logger);
    partOne->AttachSaveStorage(saveStorage);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::Tick(const Napi::CallbackInfo& info)
{
  ANTIGO_CONTEXT_INIT(ctx);

  try {
    tickEnv = info.Env();

    bool tickFinished = false;
    while (!tickFinished) {
      try {
        server->Tick(PartOne::HandlePacket, partOne.get());
        tickFinished = true;
      } catch (const std::exception& e) {
        logger->error("{}", e.what());
        while (antigo::HasExceptionWitness()) {
          auto w = antigo::PopExceptionWitness();
          logger->error(w.ToString());
        }
      }
    }

    partOne->Tick();
    std::erase_if(storySaves, [](const auto& entry) {
      return entry.second &&
        entry.second->GetState() == SaveReceipt::State::Durable;
    });
  } catch (const std::exception& e) {
    std::string msg = e.what();
    while (antigo::HasExceptionWitness()) {
      auto w = antigo::PopExceptionWitness();
      msg += '\n';
      msg += w.ToString();
    }
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }

  while (antigo::HasExceptionWitnessOrphan()) {
    auto w = antigo::PopExceptionWitnessOrphan();
    logger->error(w.ToString());
  }

  return info.Env().Undefined();
}

Napi::Value ScampServer::On(const Napi::CallbackInfo& info)
{
  auto on = emitter.Get("on").As<Napi::Function>();
  on.Call(emitter.Value(), { info[0], info[1] });
  return info.Env().Undefined();
}

Napi::Value ScampServer::CreateActor(const Napi::CallbackInfo& info)
{
  try {
    auto formId = NapiHelper::ExtractUInt32(info[0], "formId");
    auto pos = NapiHelper::ExtractNiPoint3(info[1], "pos");
    auto angleZ = NapiHelper::ExtractFloat(info[2], "angleZ");
    auto cellOrWorld = NapiHelper::ExtractUInt32(info[3], "cellOrWorld");

    int32_t userProfileId = -1;
    if (info[4].IsNumber()) {
      userProfileId = info[4].As<Napi::Number>().Int32Value();
    }

    const bool story = info.Length() > 5 && info[5].IsBoolean() &&
      info[5].As<Napi::Boolean>().Value();
    uint64_t seed = 0;
    if (story) {
      if (userProfileId < 0)
        throw std::invalid_argument("New story requires a player profile");
      std::random_device random;
      seed = (static_cast<uint64_t>(random()) << 32) |
        static_cast<uint32_t>(random());
    }
    uint32_t res =
      partOne->CreateActor(formId, pos, angleZ, cellOrWorld, userProfileId);
    if (story)
      QuestJournal::InitializeNewStory(
        partOne->worldState.GetFormAt<MpActor>(res), seed,
        newGameStarts ? &*newGameStarts : nullptr);
    return Napi::Number::New(info.Env(), res);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
}

Napi::Value ScampServer::SetUserActor(const Napi::CallbackInfo& info)
{
  auto userId = info[0].As<Napi::Number>().Uint32Value();
  auto actorFormId = info[1].As<Napi::Number>().Uint32Value();
  try {
    partOne->SetUserActor(userId, actorFormId);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetQuestJournalStamp(const Napi::CallbackInfo& info)
{
  const auto id = info[0].As<Napi::Number>().Uint32Value();
  try {
    auto& actor = partOne->worldState.GetFormAt<MpActor>(id);
    return Napi::String::New(info.Env(), QuestJournal::SnapshotStamp(actor));
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::GetUserActor(const Napi::CallbackInfo& info)
{
  auto userId = info[0].As<Napi::Number>().Uint32Value();
  try {
    return Napi::Number::New(info.Env(), partOne->GetUserActor(userId));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetUserGuid(const Napi::CallbackInfo& info)
{
  auto userId = info[0].As<Napi::Number>().Uint32Value();
  try {
    return Napi::String::New(info.Env(), partOne->GetUserGuid(userId));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::IsConnected(const Napi::CallbackInfo& info)
{
  auto userId = info[0].As<Napi::Number>().Uint32Value();
  try {
    return Napi::Boolean::New(info.Env(), partOne->IsConnected(userId));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetActorName(const Napi::CallbackInfo& info)
{
  auto actorId = info[0].As<Napi::Number>().Uint32Value();
  try {
    return Napi::String::New(info.Env(), partOne->GetActorName(actorId));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetActorPos(const Napi::CallbackInfo& info)
{
  auto actorId = info[0].As<Napi::Number>().Uint32Value();
  try {
    auto pos = partOne->GetActorPos(actorId);
    auto res = Napi::Array::New(info.Env(), 3);
    for (uint32_t i = 0; i < 3; ++i)
      res.Set(i, Napi::Number::New(info.Env(), pos[i]));
    return res;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetActorCellOrWorld(const Napi::CallbackInfo& info)
{
  auto actorId = info[0].As<Napi::Number>().Uint32Value();
  try {
    return Napi::Number::New(info.Env(),
                             partOne->GetActorCellOrWorld(actorId));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::DestroyActor(const Napi::CallbackInfo& info)
{
  auto actorFormId = info[0].As<Napi::Number>().Uint32Value();
  try {
    partOne->DestroyActor(actorFormId);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::SetRaceMenuOpen(const Napi::CallbackInfo& info)
{
  auto formId = info[0].As<Napi::Number>().Uint32Value();
  auto open = info[1].As<Napi::Boolean>().operator bool();
  try {
    partOne->SetRaceMenuOpen(formId, open);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetActorsByProfileId(const Napi::CallbackInfo& info)
{
  auto profileId = info[0].As<Napi::Number>().Int32Value();
  try {
    auto& actors = partOne->GetActorsByProfileId(profileId);

    auto result = Napi::Array::New(info.Env(), actors.size());
    uint32_t counter = 0;
    for (auto& ac : actors) {
      result.Set(counter, ac);
      ++counter;
    }
    return result;

  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
}

Napi::Value ScampServer::SetEnabled(const Napi::CallbackInfo& info)
{
  auto actorFormId = info[0].As<Napi::Number>().Uint32Value();
  auto enabled = static_cast<bool>(info[1].As<Napi::Boolean>());
  try {
    partOne->SetEnabled(actorFormId, enabled);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::SendCustomPacket(const Napi::CallbackInfo& info)
{
  auto userId = info[0].As<Napi::Number>().Uint32Value();
  auto string = info[1].As<Napi::String>().operator std::string();
  try {
    partOne->SendCustomPacket(userId, string);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::CreateBot(const Napi::CallbackInfo& info)
{
  if (!this->serverMock) {
    throw Napi::Error::New(info.Env(), "Bad serverMock");
  }
  auto serverCombined =
    std::dynamic_pointer_cast<Networking::ServerCombined>(this->server);
  if (!serverCombined) {
    throw Napi::Error::New(
      info.Env(),
      "Expected server to be instance of Networking::ServerCombined");
  }

  if (info.Length() && !info[0].IsBoolean())
    throw Napi::TypeError::New(info.Env(),
                               "captureCustomPackets must be boolean");
  auto pair = this->serverMock->CreateClient();
  auto bot = std::make_shared<Bot>(
    pair.first, info.Length() && info[0].As<Napi::Boolean>().Value());

  auto jBot = Napi::Object::New(info.Env());

  jBot.Set(
    "watchActor",
    Napi::Function::New(info.Env(), [bot](const Napi::CallbackInfo& call) {
      try {
        bot->WatchActor(NapiHelper::ExtractUInt32(call[0], "actor idx"));
      } catch (const std::exception& e) {
        throw Napi::Error::New(call.Env(), e.what());
      }
    }));
  jBot.Set(
    "pollActorTrace",
    Napi::Function::New(info.Env(), [bot](const Napi::CallbackInfo& call) {
      try {
        const auto trace = bot->PollActorTrace();
        auto result = Napi::Array::New(call.Env(), trace.size());
        for (uint32_t i = 0; i < trace.size(); ++i)
          result.Set(i, bool(trace[i]));
        return result;
      } catch (const std::exception& e) {
        throw Napi::Error::New(call.Env(), e.what());
      }
    }));
  jBot.Set(
    "pollActorHealthTrace",
    Napi::Function::New(info.Env(), [bot](const Napi::CallbackInfo& call) {
      try {
        const auto trace = bot->PollActorHealthTrace();
        auto result = Napi::Array::New(call.Env(), trace.size());
        for (uint32_t i = 0; i < trace.size(); ++i) {
          auto value = Napi::Object::New(call.Env());
          value.Set("epoch", trace[i].first);
          value.Set("health", trace[i].second);
          result.Set(i, value);
        }
        return result;
      } catch (const std::exception& e) {
        throw Napi::Error::New(call.Env(), e.what());
      }
    }));
  jBot.Set(
    "pollCustomPackets",
    Napi::Function::New(info.Env(), [bot](const Napi::CallbackInfo& info) {
      try {
        std::optional<std::string> epoch;
        if (info.Length() && !info[0].IsUndefined()) {
          if (!info[0].IsString())
            throw std::invalid_argument("Bot capture epoch must be a string");
          epoch = info[0].As<Napi::String>().Utf8Value();
        }
        const auto packets = bot->PollCustomPackets(epoch);
        auto result = Napi::Array::New(info.Env(), packets.size());
        for (uint32_t i = 0; i < packets.size(); ++i)
          result.Set(i, Napi::String::New(info.Env(), packets[i]));
        return result;
      } catch (const std::exception& error) {
        throw Napi::Error::New(info.Env(), error.what());
      }
    }));

  jBot.Set(
    "getUserId",
    Napi::Function::New(
      // Capture only the ID: retaining pair.first keeps the mock client alive
      // after bot.destroy(), so no disconnect event can be delivered.
      info.Env(),
      [childUserId = pair.second,
       serverCombined](const Napi::CallbackInfo& info) {
        try {
          Networking::UserId realUserId = childUserId;
          return Napi::Number::New(
            info.Env(),
            serverCombined->GetCombinedUserId(kMockServerIdx, realUserId));
        } catch (std::exception& e) {
          throw Napi::Error::New(info.Env(), std::string(e.what()));
        }
      }));

  jBot.Set(
    "destroy",
    Napi::Function::New(info.Env(), [bot](const Napi::CallbackInfo& info) {
      try {
        bot->Destroy();
        return info.Env().Undefined();
      } catch (std::exception& e) {
        throw Napi::Error::New(info.Env(), std::string(e.what()));
      }
    }));
  jBot.Set(
    "send",
    Napi::Function::New(info.Env(), [bot](const Napi::CallbackInfo& info) {
      try {
        auto argument = info[0];
        if (argument.IsTypedArray()) {
          auto arr = argument.As<Napi::Uint8Array>();
          size_t n = arr.ByteLength();
          char* data = reinterpret_cast<char*>(arr.Data());
          std::string s(data, n);
          bot->Send(s);
        } else {
          auto standardJson =
            info.Env().Global().Get("JSON").As<Napi::Object>();
          auto stringify = standardJson.Get("stringify").As<Napi::Function>();
          std::string s;
          s += Networking::MinPacketId;
          s += static_cast<std::string>(
            stringify.Call({ info[0] }).As<Napi::String>());
          bot->Send(s);
        }

        // Memory leak fix
        // TODO: Provide tick API
        bot->Tick();

        return info.Env().Undefined();
      } catch (std::exception& e) {
        throw Napi::Error::New(info.Env(), std::string(e.what()));
      }
    }));

  return jBot;
}

Napi::Value ScampServer::GetUserByActor(const Napi::CallbackInfo& info)
{
  auto formId = info[0].As<Napi::Number>().Uint32Value();
  try {
    return Napi::Number::New(info.Env(), partOne->GetUserByActor(formId));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetUserIp(const Napi::CallbackInfo& info)
{
  try {
    auto userId = info[0].As<Napi::Number>().Uint32Value();
    return Napi::String::New(info.Env(), server->GetIp(userId));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SetGameplayBlocked(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (id >= partOne->serverState.userInfo.size() ||
        !partOne->serverState.userInfo[id] || !info[1].IsBoolean())
      throw std::invalid_argument("Invalid gameplay gate request");
    if (!info[1].As<Napi::Boolean>().Value() &&
        partOne->serverState.userInfo[id]->campaignVisibilityFailed)
      throw std::runtime_error(
        "Campaign visibility failed; this connection must reconnect");
    if (!info[1].As<Napi::Boolean>().Value() &&
        !partOne->GetCampaignResume(id).is_null())
      throw std::runtime_error(
        "Cannot release gameplay during campaign recovery");
    if (!info[1].As<Napi::Boolean>().Value() && campaignVisibilityBarrier &&
        campaignVisibilityBarrier->HoldsGate(id))
      throw std::runtime_error(
        "Cannot release gameplay during a campaign visibility commit");
    partOne->serverState.userInfo[id]->gameplayBlocked =
      info[1].As<Napi::Boolean>().Value();
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::ImportNativeHelgenCharacter(const Napi::CallbackInfo& info)
{
  try {
    const auto user = NapiHelper::ExtractUInt32(info[0], "userId");
    const auto profile = NapiHelper::ExtractUInt32(info[1], "profile");
    if (user >= partOne->serverState.userInfo.size() ||
        !partOne->serverState.userInfo[user] ||
        !partOne->serverState.userInfo[user]->gameplayBlocked)
      throw std::invalid_argument("Native Helgen transfer requires a held connection");
    auto* actor = partOne->serverState.ActorByUser(user);
    if (!actor || actor->GetProfileId() != static_cast<int32_t>(profile) ||
        !actor->GetWorldInstance().empty())
      throw std::invalid_argument("Native Helgen character assignment changed");
    const auto run = info[2].As<Napi::String>().Utf8Value();
    if (run.size() != 32 || run.find_first_not_of("0123456789abcdef") != std::string::npos)
      throw std::invalid_argument("Invalid native Helgen receipt");
    actor->ImportNativeHelgen(run, nlohmann::json::parse(NapiHelper::Stringify(info.Env(), info[3])),
                             nlohmann::json::parse(NapiHelper::Stringify(info.Env(), info[4])));
    return info.Env().Undefined();
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
}

Napi::Value ScampServer::GetGameplayBlocked(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (id >= partOne->serverState.userInfo.size() ||
        !partOne->serverState.userInfo[id])
      throw std::invalid_argument("Invalid gameplay gate user");
    return Napi::Boolean::New(
      info.Env(), partOne->serverState.userInfo[id]->gameplayBlocked);
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
}

Napi::Value ScampServer::BeginPacketEpoch(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (id >= partOne->serverState.userInfo.size())
      throw std::invalid_argument("Invalid packet epoch user");
    return Napi::String::New(info.Env(), partOne->BeginPacketEpoch(id));
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
}

Napi::Value ScampServer::GetPacketEpoch(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (id >= partOne->serverState.userInfo.size())
      throw std::invalid_argument("Invalid packet epoch user");
    return Napi::String::New(info.Env(), partOne->GetPacketEpoch(id));
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
}

Napi::Value ScampServer::GetWorldBaseline(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (id >= partOne->serverState.userInfo.size() || !info[1].IsString())
      throw std::invalid_argument("Invalid world baseline request");
    return NapiHelper::ParseJson(
      info.Env(),
      partOne->GetWorldBaseline(id, info[1].As<Napi::String>().Utf8Value())
        .dump());
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
}

Napi::Value ScampServer::GetPersonalChangedInterior(
  const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() < 2 || info.Length() > 3)
      throw std::invalid_argument(
        "Expected an owner, a destination frame and an optional witness");
    auto& owner = partOne->worldState.GetFormAt<MpActor>(
      NapiHelper::ExtractUInt32(info[0], "owner"));
    const auto data = CampaignReferenceFactory::ChangedInterior(
      owner, NapiHelper::ExtractUInt32(info[1], "cell"),
      info.Length() == 3 ? NapiHelper::ExtractUInt32(info[2], "witness") : 0);
    return NapiHelper::ParseJson(info.Env(), data.dump());
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
}

Napi::Value ScampServer::HasPersonalCampaignStage(
  const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "actor");
    const auto quest = NapiHelper::ExtractUInt32(info[1], "quest");
    const auto stage = NapiHelper::ExtractUInt32(info[2], "stage");
    if (stage > UINT16_MAX)
      throw std::invalid_argument("Invalid quest stage");
    return Napi::Boolean::New(
      info.Env(),
      QuestJournal::HasPersonalStage(
        partOne->worldState.GetFormAt<MpActor>(id), quest, stage));
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::SetCampaignDoorRouter(const Napi::CallbackInfo& info)
{
  if (info.Length() != 1 || !info[0].IsFunction())
    throw Napi::TypeError::New(info.Env(),
                               "Expected a synchronous campaign door router");
  auto router = std::make_shared<Napi::FunctionReference>(
    Napi::Persistent(info[0].As<Napi::Function>()));
  partOne->worldState.routeCampaignDoor =
    [this, router](
      MpActor& actor, uint32_t original, const LocationalData& destination,
      const std::function<void(const std::string&, WorldState::DoorStep)>&
        move) {
      const auto id = actor.GetFormId();
      const auto user = partOne->GetUserByActor(id);
      if (!partOne->IsConnected(user) || partOne->GetUserActor(user) != id)
        return false;
      auto env = router->Env();
      const auto& files = partOne->worldState.espmFiles;
      auto notice = Napi::Object::New(env);
      notice.Set("actor", id);
      notice.Set("user", user);
      notice.Set("door", original);
      const auto doorRecord =
        partOne->worldState.GetEspm().GetBrowser().LookupById(original);
      const auto teleport = espm::Convert<espm::REFR>(doorRecord.rec)
                              ->GetData(partOne->worldState.GetEspmCache())
                              .teleport;
      notice.Set("returnDoor",
                 doorRecord.ToGlobalId(teleport->destinationDoor));
      notice.Set("from", actor.GetCellOrWorld().ToFormId(files));
      notice.Set("to", destination.cellOrWorldDesc.ToFormId(files));
      auto pos = Napi::Array::New(env, 3);
      for (size_t i = 0; i < 3; ++i)
        pos.Set(i, destination.pos[i]);
      notice.Set("pos", pos);
      auto active = std::make_shared<bool>(true);
      bool applied = false;
      const auto commit =
        Napi::Function::New(env, [&, active](const Napi::CallbackInfo& call) {
          if (!*active)
            throw Napi::Error::New(call.Env(),
                                   "Campaign door crossing expired");
          if (applied || call.Length() != 2 || !call[0].IsString() ||
              !call[1].IsString() || !partOne->IsConnected(user) ||
              partOne->GetUserActor(user) != id)
            throw Napi::Error::New(call.Env(),
                                   "Campaign door crossing was replaced");
          const auto key = call[0].As<Napi::String>().Utf8Value();
          if (key.size() > 128 ||
              (!key.empty() && !key.starts_with("campaign:")))
            throw Napi::Error::New(call.Env(), "Invalid campaign door phase");
          const auto requested = call[1].As<Napi::String>().Utf8Value();
          const auto step = requested == "check" ? WorldState::DoorStep::Check
            : requested == "activateSource"
            ? WorldState::DoorStep::ActivateSource
            : WorldState::DoorStep::Cross;
          if (step == WorldState::DoorStep::Cross && requested != "cross")
            throw Napi::Error::New(call.Env(), "Unknown campaign door step");
          try {
            move(key, step);
          } catch (const std::exception& e) {
            throw Napi::Error::New(call.Env(), e.what());
          }
          applied = step == WorldState::DoorStep::Cross;
        });
      try {
        const auto handled = router->Call({ notice, commit });
        *active = false;
        if (!handled.IsBoolean() ||
            handled.As<Napi::Boolean>().Value() != applied)
          throw std::runtime_error(
            "Campaign door router did not finish synchronously");
        return applied;
      } catch (...) {
        *active = false;
        throw;
      }
    };
  return info.Env().Undefined();
}

Napi::Value ScampServer::SetCampaignVisibilityCallbacks(
  const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() < 2 || info.Length() > 3 ||
        (info.Length() == 3 && !info[2].IsFunction()))
      throw std::invalid_argument(
        "Expected paired visibility callbacks and an optional party verifier");
    if (campaignVisibilityBarrier && campaignVisibilityBarrier->IsActive())
      throw std::runtime_error(
        "Cannot replace an active campaign visibility barrier");
    if (info.Length() == 2 && info[0].IsNull() && info[1].IsNull()) {
      partOne->worldState.SetCampaignVisibilityCallbacks({}, {});
      campaignVisibilityBarrier.reset();
      return info.Env().Undefined();
    }
    if (!info[0].IsFunction() || !info[1].IsFunction())
      throw std::invalid_argument(
        "Campaign visibility callbacks must both be functions or null");
    auto before = std::make_shared<Napi::FunctionReference>(
      Napi::Persistent(info[0].As<Napi::Function>()));
    auto after = std::make_shared<Napi::FunctionReference>(
      Napi::Persistent(info[1].As<Napi::Function>()));
    auto bridge = std::make_shared<CampaignVisibilityBarrier>(
      *partOne,
      [before](uint32_t owner, const auto& users) {
        return CallCampaignVisibilityHook(*before, owner, users);
      },
      [after](uint32_t owner, const auto& users, bool synchronized) {
        return CallCampaignVisibilityHook(*after, owner, users, synchronized);
      },
      [transport = server](Networking::UserId user) {
        transport->CloseConnection(user);
      });
    WorldState::GuestPickupCapture capture;
    if (info.Length() == 3) {
      auto party = std::make_shared<Napi::FunctionReference>(
        Napi::Persistent(info[2].As<Napi::Function>()));
      capture = [party, bridge](MpActor& guest, MpActor& owner) {
        return bridge->CaptureGuestPickup(
          guest, owner, [&]() -> WorldState::GuestPickupCheck {
            const auto env = party->Env();
            auto visit =
              party->Call({ Napi::Number::New(env, guest.GetFormId()),
                            Napi::Number::New(env, owner.GetFormId()) });
            if (!visit.IsFunction())
              return {};
            auto check = std::make_shared<Napi::FunctionReference>(
              Napi::Persistent(visit.As<Napi::Function>()));
            return [check] {
              auto result = check->Call({});
              return result.IsBoolean() && result.As<Napi::Boolean>().Value();
            };
          });
      };
    }
    partOne->worldState.SetCampaignVisibilityCallbacks(
      [bridge](MpActor& owner) { bridge->BeforeCommit(owner); },
      [bridge](MpActor& owner, bool synchronized) {
        bridge->AfterCommit(owner, synchronized);
      },
      std::move(capture));
    campaignVisibilityBarrier = std::move(bridge);
  } catch (const std::exception& error) {
    throw Napi::Error::New(info.Env(), error.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::Kick(const Napi::CallbackInfo& info)
{
  try {
    auto userId = info[0].As<Napi::Number>().Uint32Value();
    server->CloseConnection(userId);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::GetLocalizedString(const Napi::CallbackInfo& info)
{
  try {
    auto translatedString = info.Env().Undefined();

    auto globalRecordId = NapiHelper::ExtractUInt32(info[0], "globalRecordId");

    std::string language = defaultLanguage;
    if (info.Length() >= 2 && info[1].IsString()) {
      language = info[1].As<Napi::String>().Utf8Value();
    }

    if (language.empty()) {
      return translatedString;
    }

    auto it = localizationProviders.find(language);
    if (it == localizationProviders.end()) {
      if (serverSettings["dataDir"].is_null()) {
        return translatedString;
      }
      auto provider = std::make_shared<LocalizationProvider>(
        serverSettings["dataDir"], language);

      if (provider->IsEmpty()) {
        if (!cachedAvailableLanguages) {
          cachedAvailableLanguages =
            LocalizationProvider::GetAvailableLanguages(
              serverSettings["dataDir"]);
        }
        std::string availableStr;
        for (auto& lang : *cachedAvailableLanguages) {
          if (!availableStr.empty()) {
            availableStr += ", ";
          }
          availableStr += lang;
        }
        spdlog::warn(
          "getLocalizedString: language '{}' has no strings loaded. "
          "Available languages on disk: [{}]. "
          "Falling back to default language '{}'.",
          language, availableStr, defaultLanguage);
        language = defaultLanguage;
        it = localizationProviders.find(language);
        if (it == localizationProviders.end()) {
          return translatedString;
        }
      } else {
        localizationProviders[language] = provider;
        it = localizationProviders.find(language);
      }
    }

    auto& localizationProvider = it->second;

    auto lookupRes =
      partOne->GetEspm().GetBrowser().LookupById(globalRecordId);

    if (!lookupRes.rec) {
      return translatedString;
    }

    auto& cache = partOne->worldState.GetEspmCache();

    espm::IterateFields_(
      lookupRes.rec,
      [&](const char* type, uint32_t size, const char* data) {
        if (std::string(type, 4) != "FULL" || size != 4) {
          return;
        }

        auto stringId = *reinterpret_cast<const uint32_t*>(data);
        if (!serverSettings["loadOrder"].is_array()) {
          return;
        }

        for (size_t i = 0; i < serverSettings["loadOrder"].size(); ++i) {
          if (i != lookupRes.fileIdx) {
            continue;
          }

          std::filesystem::path loadOrderElement =
            static_cast<std::string>(serverSettings["loadOrder"][i]);

          auto fileNameFull = loadOrderElement.filename().string();
          auto fileNameWithoutExt =
            fileNameFull.substr(0, fileNameFull.find_last_of("."));

          std::transform(fileNameWithoutExt.begin(), fileNameWithoutExt.end(),
                         fileNameWithoutExt.begin(),
                         [](unsigned char c) { return std::tolower(c); });

          translatedString = Napi::String::New(
            info.Env(),
            localizationProvider->Get(fileNameWithoutExt, stringId));
        }
      },
      cache);

    return translatedString;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetServerSettings(const Napi::CallbackInfo& info)
{
  try {
    if (parsedServerSettings.IsEmpty()) {
      parsedServerSettings =
        Napi::Persistent(NapiHelper::ParseJson(info.Env(), serverSettings));
    }
    return parsedServerSettings.Value();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::Clear(const Napi::CallbackInfo& info)
{
  try {
    gamemodeApiState = GamemodeApi::State();
    partOne->NotifyGamemodeApiStateChanged(gamemodeApiState);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), (std::string)e.what());
  }
  return info.Env().Undefined();
}

Napi::Value ScampServer::MakeProperty(const Napi::CallbackInfo& info)
{
  try {
    static const auto kAlphabet = GetPropertyAlphabet();
    static const std::pair<size_t, size_t> kMinMaxSize = { 1, 128 };
    auto isUnique = [this](const std::string& s) {
      return gamemodeApiState.createdProperties.count(s) == 0;
    };
    auto propertyName = NapiHelper::ExtractString(
      info[0], "propertyName", kAlphabet, kMinMaxSize, isUnique);

    GamemodeApi::PropertyInfo propertyInfo;

    auto options = NapiHelper::ExtractObject(info[1], "options");

    std::vector<std::pair<std::string, bool*>> booleans{
      { "isVisibleByOwner", &propertyInfo.isVisibleByOwner },
      { "isVisibleByNeighbors", &propertyInfo.isVisibleByNeighbors }
    };
    for (auto [optionName, ptr] : booleans) {
      std::string argName = "options." + optionName;
      auto v = NapiHelper::ExtractBoolean(options.Get(optionName.data()),
                                          argName.data());
      *ptr = static_cast<bool>(v);
    }

    std::vector<std::pair<std::string, std::string*>> strings{
      { "updateNeighbor", &propertyInfo.updateNeighbor },
      { "updateOwner", &propertyInfo.updateOwner }
    };
    for (auto [optionName, ptr] : strings) {
      std::string argName = "options." + optionName;
      static const std::pair<size_t, size_t> kMinMaxSize = { 0, 100 * 1024 };
      auto v =
        NapiHelper::ExtractString(options.Get(optionName.data()),
                                  argName.data(), std::nullopt, kMinMaxSize);
      *ptr = static_cast<std::string>(v);
    }

    gamemodeApiState.createdProperties[propertyName] = propertyInfo;
    partOne->NotifyGamemodeApiStateChanged(gamemodeApiState);

    return info.Env().Undefined();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::MakeEventSource(const Napi::CallbackInfo& info)
{
  try {
    static const auto kAlphabet = GetPropertyAlphabet();
    static const std::pair<size_t, size_t> kMinMaxSizeEventName = { 1, 128 };
    auto isUnique = [this](const std::string& s) {
      return gamemodeApiState.createdEventSources.count(s) == 0;
    };
    auto eventName = NapiHelper::ExtractString(info[0], "eventName", kAlphabet,
                                               kMinMaxSizeEventName);

    static const std::pair<size_t, size_t> kMinMaxSizeFunctionBody = {
      0, 100 * 1024
    };
    auto functionBody = NapiHelper::ExtractString(
      info[1], "functionBody", std::nullopt, kMinMaxSizeFunctionBody);
    gamemodeApiState.createdEventSources[eventName] = { functionBody };
    partOne->NotifyGamemodeApiStateChanged(gamemodeApiState);
    return info.Env().Undefined();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::Get(const Napi::CallbackInfo& info)
{
  ANTIGO_CONTEXT_INIT(ctx);

  try {
    auto formId = NapiHelper::ExtractUInt32(info[0], "formId");
    auto propertyName = NapiHelper::ExtractString(info[1], "propertyName");

    ctx.AddUnsigned(formId);
    ctx.AddLambdaWithOwned([propertyName]() { return propertyName; });

    static auto g_standardPropertyBindings =
      PropertyBindingFactory().CreateStandardPropertyBindings();

    auto it = g_standardPropertyBindings.find(propertyName);
    if (it != g_standardPropertyBindings.end()) {
      auto res = it->second->Get(info.Env(), *this, formId);
      if (spdlog::should_log(spdlog::level::trace)) {
        spdlog::trace("ScampServer::Get {:x} - {}={} (native property)",
                      formId, propertyName,
                      static_cast<std::string>(res.ToString()));
      }
      return res;
    } else {
      auto res = PropertyBindingFactory()
                   .CreateCustomPropertyBinding(propertyName)
                   ->Get(info.Env(), *this, formId);
      if (spdlog::should_log(spdlog::level::trace)) {
        spdlog::trace("ScampServer::Get {:x} - {}={} (custom property)",
                      formId, propertyName,
                      static_cast<std::string>(res.ToString()));
      }
      return res;
    }

  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::Set(const Napi::CallbackInfo& info)
{
  try {
    auto formId = NapiHelper::ExtractUInt32(info[0], "formId");
    auto propertyName = NapiHelper::ExtractString(info[1], "propertyName");
    auto value = info[2];

    static auto g_standardPropertyBindings =
      PropertyBindingFactory().CreateStandardPropertyBindings();

    auto it = g_standardPropertyBindings.find(propertyName);
    if (it != g_standardPropertyBindings.end()) {
      if (spdlog::should_log(spdlog::level::trace)) {
        spdlog::trace("ScampServer::Set {:x} - {}={} (native property)",
                      formId, propertyName,
                      static_cast<std::string>(value.ToString()));
      }
      it->second->Set(info.Env(), *this, formId, value);
    } else {
      if (spdlog::should_log(spdlog::level::trace)) {
        spdlog::trace("ScampServer::Set {:x} - {}={} (custom property)",
                      formId, propertyName,
                      static_cast<std::string>(value.ToString()));
      }
      PropertyBindingFactory()
        .CreateCustomPropertyBinding(propertyName)
        ->Set(info.Env(), *this, formId, value);
    }

    return info.Env().Undefined();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::Place(const Napi::CallbackInfo& info)
{
  try {
    auto globalRecordId = NapiHelper::ExtractUInt32(info[0], "globalRecordId");
    auto akFormToPlace =
      partOne->GetEspm().GetBrowser().LookupById(globalRecordId);
    if (!akFormToPlace.rec) {
      std::stringstream ss;
      ss << std::hex << "Bad record Id " << globalRecordId;
      throw std::runtime_error(ss.str());
    }

    std::string type = akFormToPlace.rec->GetType().ToString();

    LocationalData locationalData = { { 0, 0, 0 },
                                      { 0, 0, 0 },
                                      FormDesc::Tamriel() };
    FormCallbacks callbacks = partOne->CreateFormCallbacks();

    std::unique_ptr<MpObjectReference> newRefr;
    if (akFormToPlace.rec->GetType() == "NPC_") {
      auto actor = new MpActor(locationalData, callbacks, globalRecordId);
      newRefr.reset(actor);
    } else {
      newRefr.reset(new MpObjectReference(locationalData, callbacks,
                                          globalRecordId, type));
    }

    auto worldState = &partOne->worldState;
    auto newRefrId = worldState->GenerateFormId();
    worldState->AddForm(std::move(newRefr), newRefrId);

    auto& refr = worldState->GetFormAt<MpObjectReference>(newRefrId);
    refr.ForceSubscriptionsUpdate();

    return Napi::Number::New(info.Env(), refr.GetFormId());
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::LookupEspmRecordById(const Napi::CallbackInfo& info)
{
  try {
    auto globalRecordId = NapiHelper::ExtractUInt32(info[0], "globalRecordId");

    auto espmLookupResult = Napi::Object::New(info.Env());

    auto lookupRes =
      partOne->GetEspm().GetBrowser().LookupById(globalRecordId);
    if (lookupRes.rec) {
      auto& cache = partOne->worldState.GetEspmCache();

      std::vector<Napi::Value> fields;
      espm::IterateFields_(
        lookupRes.rec,
        [&](const char* type, uint32_t size, const char* data) {
          auto uint8arr = Napi::Uint8Array::New(info.Env(), size);
          memcpy(uint8arr.Data(), data, size);

          auto field = Napi::Object::New(info.Env());
          field.Set("type",
                    Napi::String::New(info.Env(), std::string(type, 4)));
          field.Set("data", uint8arr);
          fields.push_back(field);
        },
        cache);
      auto fieldsArray = Napi::Array::New(info.Env(), fields.size());
      for (size_t i = 0; i < fields.size(); i++) {
        fieldsArray.Set(i, fields[i]);
      }

      auto id = Napi::Number::New(info.Env(), lookupRes.rec->GetId());
      auto edid =
        Napi::String::New(info.Env(), lookupRes.rec->GetEditorId(cache));
      auto type =
        Napi::String::New(info.Env(), lookupRes.rec->GetType().ToString());
      auto flags = Napi::Number::New(info.Env(), lookupRes.rec->GetFlags());

      auto record = Napi::Object::New(info.Env());
      record.Set("id", id);
      record.Set("editorId", edid);
      record.Set("type", type);
      record.Set("flags", flags);
      record.Set("fields", fieldsArray);
      espmLookupResult.Set("record", record);

      espmLookupResult.Set("fileIndex",
                           Napi::Number::New(info.Env(), lookupRes.fileIdx));

      espmLookupResult.Set(
        "toGlobalRecordId",
        Napi::Function::New(
          info.Env(), [lookupRes](const Napi::CallbackInfo& info) {
            auto localRecordId =
              NapiHelper::ExtractUInt32(info[0], "localRecordId");
            uint32_t res = lookupRes.ToGlobalId(localRecordId);
            return Napi::Number::New(info.Env(), res);
          }));
    }

    return espmLookupResult;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetNeighborsByPosition(const Napi::CallbackInfo& info)
{
  try {
    auto cellOrWorldDesc = FormDesc::FromString(
      NapiHelper::ExtractString(info[0], "cellOrWorldDesc"));
    auto pos = NapiHelper::ExtractNiPoint3(info[1], "pos");

    auto cellX = static_cast<int32_t>(pos[0] / 4096);
    auto cellY = static_cast<int32_t>(pos[1] / 4096);
    auto& refs = partOne->worldState.GetNeighborsByPosition(
      cellOrWorldDesc.ToFormId(partOne->worldState.espmFiles), cellX, cellY);

    Napi::Array arr = Napi::Array::New(info.Env(), refs.size());
    for (auto ref : refs) {
      arr.Set(arr.Length(), Napi::Number::New(info.Env(), ref->GetFormId()));
    }
    return arr;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetAllForms(const Napi::CallbackInfo& info)
{
  try {
    uint32_t modIndex = NapiHelper::ExtractUInt32(info[0], "modIndex");

    std::shared_ptr<std::vector<uint32_t>> forms =
      partOne->worldState.GetAllForms(modIndex);

    if (!forms) {
      static const auto kEmptyVector =
        std::make_shared<std::vector<uint32_t>>();
      forms = kEmptyVector;
    }

    size_t bufferSizeBytes = forms->size() * sizeof(uint32_t);
    void* data = const_cast<uint32_t*>(forms->data());

    Napi::ArrayBuffer arrayBuffer = Napi::ArrayBuffer::New(
      info.Env(), data, bufferSizeBytes,
      [forms](Napi::Env /*env*/, void* /*externalData*/) mutable {
        forms.reset();
      });

    size_t elementCount = forms->size();
    Napi::TypedArray typedArray =
      Napi::Uint32Array::New(info.Env(), elementCount, arrayBuffer, 0);

    return typedArray;

  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetEspmLoadOrder(const Napi::CallbackInfo& info)
{
  try {
    auto fileNames = partOne->GetEspm().GetFileNames();
    auto arr = Napi::Array::New(info.Env(), fileNames.size());
    for (int i = 0; i < static_cast<int>(fileNames.size()); ++i) {
      arr.Set(i, Napi::String::New(info.Env(), fileNames[i]));
    }
    return arr;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetDescFromId(const Napi::CallbackInfo& info)
{
  try {
    auto formId = NapiHelper::ExtractUInt32(info[0], "formId");
    auto espmFileNames = partOne->GetEspm().GetFileNames();
    auto formDesc = FormDesc::FromFormId(formId, espmFileNames);

    return Napi::String::New(info.Env(), formDesc.ToString());
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetIdFromDesc(const Napi::CallbackInfo& info)
{
  try {
    auto formDescStr = NapiHelper::ExtractString(info[0], "formDesc");
    auto formDesc = FormDesc::FromString(formDescStr);
    auto espmFileNames = partOne->GetEspm().GetFileNames();

    return Napi::Number::New(info.Env(), formDesc.ToFormId(espmFileNames));
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

namespace {
VarValue CallPapyrusFunctionImpl(const std::shared_ptr<PartOne>& partOne,
                                 CallType callType,
                                 const std::string& className,
                                 const std::string& functionName,
                                 const VarValue& self,
                                 std::vector<VarValue>& args)
{
  bool treatNumberAsInt = false; // TODO?

  VarValue res;

  auto& vm = partOne->worldState.GetPapyrusVm();
  if (callType == CallType::Method) {
    if (self.GetType() == VarValue::Type::kType_Object) {
      res = vm.CallMethod(static_cast<IGameObject*>(self), functionName.data(),
                          args);
    } else {
      throw std::runtime_error(
        "Can't call Papyrus method on non-object self '" + self.ToString() +
        "'");
    }
  } else if (callType == CallType::Global) {
    res = vm.CallStatic(className, functionName, args);
  } else {
    throw std::runtime_error(
      "Unknown call type, expected one of ['method', 'global']");
  }

  return res;
}
}

Napi::Value ScampServer::CallPapyrusFunction(const Napi::CallbackInfo& info)
{
  // This function throws exceptions in case of bad input
  // But it also catches exceptions from the Papyrus VM functions
  // This is because
  // 1) they're rare and unexpected, and we don't want to crash the sever
  // 2) in Papyrus (not JS) we catch them all. so it's consistent
  // 3) we plan replacing all exceptions with logs in Papyrus VM functions
  try {
    auto callType = NapiHelper::ExtractString(info[0], "callType");
    auto className = NapiHelper::ExtractString(info[1], "className");
    auto functionName = NapiHelper::ExtractString(info[2], "functionName");
    auto self = PapyrusUtils::GetPapyrusValueFromJsValue(info[3], false,
                                                         partOne->worldState);

    auto arr = NapiHelper::ExtractArray(info[4], "args");
    auto arrSize = arr.Length();

    bool treatNumberAsInt = false; // TODO?

    std::vector<VarValue> args;
    args.resize(arrSize);
    for (int i = 0; i < arrSize; ++i) {
      args[i] = PapyrusUtils::GetPapyrusValueFromJsValue(
        arr.Get(i), treatNumberAsInt, partOne->worldState);
    }

    CallType callTypeEnum;

    if (callType == "method") {
      callTypeEnum = CallType::Method;
    } else if (callType == "global") {
      callTypeEnum = CallType::Global;
    } else {
      throw std::runtime_error("Unknown call type '" + callType +
                               "', expected one of ['method', 'global']");
    }

    auto res = CallPapyrusFunctionImpl(partOne, callTypeEnum, className,
                                       functionName, self, args);

    return PapyrusUtils::GetJsValueFromPapyrusValue(
      info.Env(), res, partOne->worldState.espmFiles);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::RegisterPapyrusFunction(
  const Napi::CallbackInfo& info)
{
  try {
    auto callType = NapiHelper::ExtractString(info[0], "callType");
    auto className = NapiHelper::ExtractString(info[1], "className");
    auto functionName = NapiHelper::ExtractString(info[2], "functionName");
    auto f = NapiHelper::ExtractFunction(info[3], "f");

    std::shared_ptr<Napi::Reference<Napi::Function>> functionRef(
      new Napi::Reference<Napi::Function>(
        Napi::Persistent<Napi::Function>(f)));

    auto& vm = partOne->worldState.GetPapyrusVm();

    auto* wst = &partOne->worldState;

    FunctionType fType;

    if (callType == "method") {
      fType = FunctionType::Method;
    } else if (callType == "global") {
      fType = FunctionType::GlobalFunction;
    } else {
      throw std::runtime_error("Unknown callType " + callType);
    }

    vm.RegisterFunction(
      className, functionName, fType,
      [functionRef, wst, env = info.Env()](const VarValue& self,
                                           const std::vector<VarValue>& args) {
        Napi::Value jsSelf =
          PapyrusUtils::GetJsValueFromPapyrusValue(env, self, wst->espmFiles);

        auto jsArgs = Napi::Array::New(env, args.size());
        for (int i = 0; i < static_cast<int>(args.size()); ++i) {
          jsArgs.Set(i,
                     PapyrusUtils::GetJsValueFromPapyrusValue(env, args[i],
                                                              wst->espmFiles));
        }

        auto jsResult = functionRef->Value().Call({ jsSelf, jsArgs });

        bool treatResultAsInt = false; // TODO?

        return PapyrusUtils::GetPapyrusValueFromJsValue(
          jsResult, treatResultAsInt, *wst);
      });

    return info.Env().Undefined();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SetPacketHistoryRecording(
  const Napi::CallbackInfo& info)
{
  try {
    auto userId = NapiHelper::ExtractUInt32(info[0], "userId");
    bool isRecording = NapiHelper::ExtractBoolean(info[1], "isRecording");
    partOne->SetPacketHistoryRecording(userId, isRecording);
    return info.Env().Undefined();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetPacketHistory(const Napi::CallbackInfo& info)
{
  try {
    auto userId = NapiHelper::ExtractUInt32(info[0], "userId");
    auto history = partOne->GetPacketHistory(userId);
    return PacketHistoryWrapper::ToNapiValue(history, info.Env());
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::ClearPacketHistory(const Napi::CallbackInfo& info)
{
  try {
    auto userId = NapiHelper::ExtractUInt32(info[0], "userId");
    partOne->ClearPacketHistory(userId);
    return info.Env().Undefined();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::RequestPacketHistoryPlayback(
  const Napi::CallbackInfo& info)
{
  try {
    auto userId = NapiHelper::ExtractUInt32(info[0], "userId");
    auto packetHistory = NapiHelper::ExtractObject(info[1], "packetHistory");

    PacketHistory history = PacketHistoryWrapper::FromNapiValue(packetHistory);

    partOne->RequestPacketHistoryPlayback(userId, history);
    return info.Env().Undefined();
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::FindFormsByPropertyValue(
  const Napi::CallbackInfo& info)
{
  try {
    auto propertyName = NapiHelper::ExtractString(info[0], "propertyName");
    auto propertyValue = info[1];

    if (!StartsWith(propertyName,
                    MpObjectReference::GetPropertyPrefixPrivateIndexed())) {
      spdlog::error("FindFormsByPropertyValue - Attempt to search for "
                    "non-indexed property '{}'",
                    propertyName);
    }

    auto propertyValueStringified =
      NapiHelper::Stringify(info.Env(), propertyValue);

    auto mapKey = partOne->worldState.MakePrivateIndexedPropertyMapKey(
      propertyName, propertyValueStringified);

    auto& formIds =
      partOne->worldState.GetActorsByPrivateIndexedProperty(mapKey);
    auto result = Napi::Array::New(info.Env(), formIds.size());
    uint32_t i = 0;
    for (auto formId : formIds) {
      result.Set(i, Napi::Number::New(info.Env(), formId));
      ++i;
    }
    return result;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::GetPrometheusMetrics(const Napi::CallbackInfo& info)
{
  try {
    return Napi::String::New(info.Env(), promRegistry->serialize());
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SP3ListClasses(const Napi::CallbackInfo& info)
{
  try {
    auto classNames = partOne->worldState.GetPapyrusVm().ListClasses();

    auto result = Napi::Array::New(info.Env(), 0);

    for (auto& className : classNames) {
      result.Set(result.Length(),
                 Napi::String::New(info.Env(), className.data()));
    }

    return result;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SP3GetBaseClass(const Napi::CallbackInfo& info)
{
  try {
    auto className = NapiHelper::ExtractString(info[0], "className");
    CIString baseClass =
      partOne->worldState.GetPapyrusVm().GetBaseClass(className.data());
    return Napi::String::New(info.Env(), baseClass.data());
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SP3ListStaticFunctions(const Napi::CallbackInfo& info)
{
  try {
    auto className = NapiHelper::ExtractString(info[0], "className");
    auto staticFunctions =
      partOne->worldState.GetPapyrusVm().ListStaticFunctions(className.data());
    auto result = Napi::Array::New(info.Env(), staticFunctions.size());
    size_t i = 0;
    for (auto& staticFunction : staticFunctions) {
      result.Set(i, Napi::String::New(info.Env(), staticFunction.data()));
      ++i;
    }
    return result;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SP3ListMethods(const Napi::CallbackInfo& info)
{
  try {
    auto className = NapiHelper::ExtractString(info[0], "className");
    auto methods =
      partOne->worldState.GetPapyrusVm().ListMethods(className.data());
    auto result = Napi::Array::New(info.Env(), methods.size());
    size_t i = 0;
    for (auto& method : methods) {
      result.Set(i, Napi::String::New(info.Env(), method.data()));
      ++i;
    }
    return result;
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SP3GetFunctionImplementation(
  const Napi::CallbackInfo& info)
{
  try {
    auto className = NapiHelper::ExtractString(info[1], "className");
    auto functionName = NapiHelper::ExtractString(info[2], "functionName");

    NativeFunction functionImplementationStatic, functionImplementationMethod;

    constexpr bool kIsStaticTrue = true;
    functionImplementationStatic =
      partOne->worldState.GetPapyrusVm().GetFunctionImplementation(
        className.data(), functionName.data(), kIsStaticTrue);

    constexpr bool kIsStaticFalse = false;
    functionImplementationMethod =
      partOne->worldState.GetPapyrusVm().GetFunctionImplementation(
        className.data(), functionName.data(), kIsStaticFalse);

    if (!functionImplementationStatic && !functionImplementationMethod) {
      return info.Env().Undefined();
    }

    auto function = [className, functionName, functionImplementationStatic,
                     functionImplementationMethod,
                     this](const Napi::CallbackInfo& info) -> Napi::Value {
      try {
        Napi::Value jsThis = info.This();

        // Hack to detect that this arg refers to class not to an object, so
        // it's a static call
        if (jsThis.IsObject()) {
          if (jsThis.As<Napi::Object>().Get("desc").IsUndefined()) {
            jsThis = info.Env().Undefined();
          }
        }

        std::vector<VarValue> args;

        for (size_t i = 0; i < info.Length(); ++i) {
          auto arg = PapyrusUtils::GetPapyrusValueFromJsValue(
            info[i], false, partOne->worldState);
          args.push_back(arg);
        }

        VarValue self = jsThis.IsUndefined()
          ? VarValue::None()
          : PapyrusUtils::GetPapyrusValueFromJsValue(jsThis, false,
                                                     partOne->worldState);

        CallType callType =
          jsThis.IsUndefined() ? CallType::Global : CallType::Method;

        VarValue res = CallPapyrusFunctionImpl(partOne, callType, className,
                                               functionName, self, args);

        auto jsRes = PapyrusUtils::GetJsValueFromPapyrusValue(
          info.Env(), res, partOne->worldState.espmFiles);

        if (jsRes.IsObject()) {

          PexScript::Lazy pexScriptLazy =
            partOne->worldState.GetPapyrusVm().GetPexByName(className.data());

          if (pexScriptLazy.fn) {
            std::shared_ptr<PexScript> pexScript = pexScriptLazy.fn();

            if (pexScript) {
              auto& obj = pexScript->objectTable.at(0);
              auto& states = obj.states;
              auto& autoStateName = obj.autoStateName;
              auto stateIt = std::find_if(states.begin(), states.end(),
                                          [&](const auto& state) {
                                            return state.name == autoStateName;
                                          });
              if (stateIt != states.end()) {
                auto& state = *stateIt;
                auto& functions = state.functions;
                auto functionIt = std::find_if(
                  functions.begin(), functions.end(),
                  [&](const auto& function) {
                    return Utils::stricmp(function.name.data(),
                                          functionName.data()) == 0;
                  });
                if (functionIt != functions.end()) {
                  auto& function = functionIt->function;
                  jsRes.As<Napi::Object>().Set("_sp3ObjectType",
                                               function.returnType);
                }
              }
            }
          }
        }

        return jsRes;
      } catch (std::exception& e) {
        throw Napi::Error::New(info.Env(), std::string(e.what()));
      }
    };

    return Napi::Function::New(info.Env(), function);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

Napi::Value ScampServer::SP3DynamicCast(const Napi::CallbackInfo& info)
{
  try {
    auto object = PapyrusUtils::GetPapyrusValueFromJsValue(
      info[0], false, partOne->worldState);
    auto className = NapiHelper::ExtractString(info[1], "className");

    bool result =
      partOne->worldState.GetPapyrusVm().DynamicCast(object, className.data());

    return Napi::Boolean::New(info.Env(), result);
  } catch (std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string(e.what()));
  }
}

bool ScampServer::IsGameModeInsideDeathEventHandler(
  uint32_t dyingFormId, float* outHealthPercentageBeforeDeath,
  float* outMagickaPercentageBeforeDeath,
  float* outStaminaPercentageBeforeDeath) const
{
  auto& stack = partOne->worldState.currentGameModeEventsStack;
  auto it = std::find_if(
    stack.begin(), stack.end(), [dyingFormId](GameModeEvent* event) {
      auto deathEvent = dynamic_cast<DeathEvent*>(event);
      return deathEvent && deathEvent->GetDyingActorId() == dyingFormId;
    });

  if (it == stack.end()) {
    return false;
  }

  auto deathEvent = dynamic_cast<DeathEvent*>(*it);

  if (outHealthPercentageBeforeDeath) {
    *outHealthPercentageBeforeDeath =
      deathEvent->GetHealthPercentageBeforeDeath();
  }

  if (outMagickaPercentageBeforeDeath) {
    *outMagickaPercentageBeforeDeath =
      deathEvent->GetMagickaPercentageBeforeDeath();
  }

  if (outStaminaPercentageBeforeDeath) {
    *outStaminaPercentageBeforeDeath =
      deathEvent->GetStaminaPercentageBeforeDeath();
  }

  return true;
}

Napi::Value ScampServer::ResumeCampaignActor(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (info.Length() != 4 || id >= partOne->serverState.userInfo.size())
      throw std::invalid_argument("Invalid resumeCampaignActor request");
    auto area =
      nlohmann::json::parse(NapiHelper::Stringify(info.Env(), info[3]));
    return NapiHelper::ParseJson(
      info.Env(),
      partOne
        ->ResumeCampaignActor(id, NapiHelper::ExtractUInt32(info[1], "actor"),
                              info[2].As<Napi::String>().Utf8Value(), area)
        .dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

namespace {
uint32_t ProbeFormId(const Napi::Value& value)
{
  const auto id = NapiHelper::ExtractUInt32(value, "formId");
  if (!id || value.As<Napi::Number>().DoubleValue() != id)
    throw std::invalid_argument(
      "Startup probe IDs must be positive uint32 integers");
  return id;
}

MpActor& UnassignedProbeActor(PartOne& server, const Napi::Value& value)
{
  const auto form = server.worldState.LookupFormByIdNoLoad(ProbeFormId(value));
  auto* actor = form ? form->AsActor() : nullptr;
  if (!actor ||
      server.serverState.UserByActor(actor) != Networking::InvalidUserId)
    throw std::invalid_argument(
      "Startup probes require registered unassigned actors");
  return *actor;
}

QuestScriptRuntime::ActorDialogue ProbeDialogue(
  PartOne& server, std::optional<espm::StoryEventRouteIndex>& routes,
  const Napi::Value& first, const Napi::Value& second)
{
  auto& actor1 = UnassignedProbeActor(server, first);
  auto& actor2 = UnassignedProbeActor(server, second);
  if (!routes)
    routes.emplace(server.worldState.GetEspm().GetBrowser());
  return { actor1, actor2, *routes };
}
}

Napi::Value ScampServer::ProbeActorDialogueSelection(
  const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() != 3)
      throw std::invalid_argument("Expected a campaign owner and two NPC IDs");
    auto& owner = UnassignedProbeActor(*partOne, info[0]);
    const auto dialogue =
      ProbeDialogue(*partOne, startupRoutes, info[1], info[2]);
    const auto result =
      QuestScriptRuntime::ProbeActorDialogueSelection(owner, dialogue);
    return NapiHelper::ParseJson(info.Env(), result.dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::GetQuestDialogueActivationPackages(
  const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() != 1)
      throw std::invalid_argument("Expected a quest form ID");
    auto result = nlohmann::json::array();
    for (const auto& row : espm::ReadQuestDialogueActivationPackages(
           partOne->GetEspm(), ProbeFormId(info[0]))) {
      result.push_back({ { "aliasId", row.aliasId },
                         { "packageIndex", row.packageIndex },
                         { "packageId", row.packageId },
                         { "templateId", row.templateId },
                         { "actorReference", row.actorReference },
                         { "targetReference", row.targetReference },
                         { "talkFromSelfRadius", row.talkFromSelfRadius },
                         { "lookAtTarget", row.lookAtTarget },
                         { "conditionCount", row.conditionCount },
                         { "hasPackageVmad", row.hasPackageVmad } });
    }
    return NapiHelper::ParseJson(info.Env(), result.dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::GetCampaignSceneDialoguePlan(
  const Napi::CallbackInfo& info)
{
  return ReadSceneDialoguePlan(info, false);
}

Napi::Value ScampServer::GetCampaignSceneDialoguePlanV2(
  const Napi::CallbackInfo& info)
{
  return ReadSceneDialoguePlan(info, true);
}

Napi::Value ScampServer::ReadSceneDialoguePlan(const Napi::CallbackInfo& info,
                                               bool directed)
{
  try {
    if (info.Length() != 3)
      throw std::invalid_argument(
        "Expected a campaign owner, quest and scene");
    const auto ownerForm =
      partOne->worldState.LookupFormByIdNoLoad(ProbeFormId(info[0]));
    auto* owner = ownerForm ? ownerForm->AsActor() : nullptr;
    if (!owner)
      throw std::invalid_argument(
        "Scene planning requires a loaded campaign owner");
    if (!StorySaveReady(owner->GetFormId()))
      return NapiHelper::ParseJson(
        info.Env(),
        nlohmann::json{
          { "scenePlan", nullptr },
          { "blocker",
            { { "code", "story.save-pending" },
              { "detail",
                "Story journal has not reached durable storage" } } } });
    const auto planner = directed
      ? QuestScriptRuntime::GetCampaignSceneDialoguePlanV2
      : QuestScriptRuntime::GetCampaignSceneDialoguePlan;
    const auto plan =
      planner(*owner, ProbeFormId(info[1]), ProbeFormId(info[2]));
    return NapiHelper::ParseJson(info.Env(), plan.dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

bool ScampServer::StorySaveReady(uint32_t actor)
{
  auto it = storySaves.find(actor);
  if (it == storySaves.end())
    return true;
  if (!it->second || it->second->GetState() == SaveReceipt::State::Pending)
    return false;
  if (it->second->GetState() == SaveReceipt::State::Abandoned)
    throw std::runtime_error("Story save was abandoned");
  storySaves.erase(it);
  return true;
}

// These are trusted server APIs. The adapter derives every ID and transform
// from a released party roster and its server-owned route.
Napi::Value ScampServer::SetHelgenProcessionRoster(const Napi::CallbackInfo& info)
{
  try {
    using namespace HelgenProcessionInterest;
    auto& world = partOne->worldState;
    auto owner = world.LookupFormByIdNoLoad(ProbeFormId(info[0]));
    auto* actor = owner ? owner->AsActor() : nullptr;
    if (!actor || !info[1].IsArray())
      throw std::invalid_argument("Invalid procession owner or roster");
    auto entries = info[1].As<Napi::Array>();
    auto& groups = Groups();
    if (!entries.Length()) {
      auto old = Find(*actor);
      if (old && old->owner.lock() == owner) {
        for (auto& weak : old->members)
          if (auto member = weak.lock())
            groups.erase(member.get());
        for (auto& weak : old->members) {
          if (auto member = weak.lock()) {
            if (auto* npc = member->AsActor(); npc && npc->GetWorldInstance() == old->phase)
              PublishNpcMarker(*npc, false);
            member->AsObjectReference()->ForceSubscriptionsUpdate();
          }
        }
      }
      return info.Env().Undefined();
    }
    for (auto it = groups.begin(); it != groups.end();) {
      if (it->second->owner.expired())
        it = groups.erase(it);
      else
        ++it;
    }
    if (entries.Length() > 80 || groups.count(actor))
      throw std::invalid_argument("Invalid or repeated procession roster");
    auto group = std::make_shared<Group>();
    group->owner = owner;
    group->phase = "campaign:" + std::to_string(owner->GetFormId()) + ":helgen";
    std::set<uint32_t> unique;
    for (uint32_t i = 0; i < entries.Length(); ++i) {
      auto id = ProbeFormId(entries.Get(i));
      auto form = world.LookupFormByIdNoLoad(id);
      auto* ref = form ? form->AsObjectReference() : nullptr;
      if (id < 0xff000000 || !ref || ref->IsDeleted() || ref->IsDisabled() ||
          ref->GetCellOrWorld() != FormDesc::Tamriel() || groups.count(ref) ||
          !unique.insert(id).second)
        throw std::invalid_argument("Invalid private procession participant");
      if (ref->GetBaseId() == 7) {
        auto arrival = nlohmann::json::parse(ref->GetDynamicFields()
          .GetValueDump("private.boyhouse.helgenWagonArrival"));
        if (!ref->AsActor() || (!ref->GetWorldInstance().empty() && ref->GetWorldInstance() != group->phase) ||
            !arrival.is_object() || arrival.value("status", "") != "pending" ||
            arrival.value("owner", 0u) != owner->GetFormId())
          throw std::invalid_argument("Player is not enrolled in this procession");
      } else if (ref->GetWorldInstance() != group->phase) {
        throw std::invalid_argument("Procession reference is outside its private phase");
      }
      if (ref->GetBaseId() == 0x1414d) {
        // The owner is still at the shared boarding point here. Context()
        // intentionally requires an already released, co-located owner.
        const auto binding = nlohmann::json::parse(ref->GetDynamicFields()
          .GetValueDump(CampaignReferenceBinding::kProperty));
        const auto journal = nlohmann::json::parse(actor->GetDynamicFields()
          .GetValueDump("private.boyhouse.questJournal"));
        if (binding.is_object() && binding.value("original", "") == "1b131:Skyrim.esm" &&
            binding.value("owner", "") == FormDesc::FromFormId(actor->GetFormId(),world.espmFiles).ToString() &&
            binding.value("identity", "") == CampaignReferenceBinding::GetIdentity(*actor) &&
            (journal.is_null() ||
            (journal.is_object() && journal.contains("quests") && journal.at("quests").empty())))
          group->openingJarl = id;
      }
      group->members.push_back(form);
    }
    if (!unique.count(actor->GetFormId()))
      throw std::invalid_argument("Missing procession owner");
    for (auto& weak : group->members)
      groups.emplace(weak.lock().get(), group);
    for (const auto& weak : group->members) {
      if (auto form = weak.lock()) {
        if (auto* npc = form->AsActor(); npc && npc->GetWorldInstance() == group->phase)
          PublishNpcMarker(*npc, true);
      }
    }
    return info.Env().Undefined();
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::MoveHelgenProcession(const Napi::CallbackInfo& info)
{
  try {
    auto& world = partOne->worldState;
    auto owner = world.LookupFormByIdNoLoad(ProbeFormId(info[0]));
    auto* actor = owner ? owner->AsActor() : nullptr;
    if (!actor || !info[1].IsArray())
      throw std::invalid_argument("Invalid private procession frame");
    auto group = HelgenProcessionInterest::Find(*actor);
    auto entries = info[1].As<Napi::Array>();
    if (!group || group->owner.lock() != owner || entries.Length() != group->members.size())
      throw std::invalid_argument("Missing complete private procession roster");
    struct Entry
    {
      std::shared_ptr<MpForm> form;
      NiPoint3 pos, rot;
      bool crossing;
    };
    std::vector<Entry> moves;
    std::set<uint32_t> seen;
    auto chunk = [](float n) { return static_cast<int16_t>(n / 4096); };
    for (uint32_t i = 0; i < entries.Length(); ++i) {
      auto row = NapiHelper::ExtractObject(entries.Get(i), "frame row");
      auto id = ProbeFormId(row.Get("id"));
      auto form = world.LookupFormByIdNoLoad(id);
      auto* ref = form ? form->AsObjectReference() : nullptr;
      if (!ref || ref->GetWorldInstance() != group->phase ||
          HelgenProcessionInterest::Find(*ref) != group || !seen.insert(id).second ||
          ref->GetCellOrWorld() != FormDesc::Tamriel() || ref->IsDeleted() ||
          ref->IsDisabled() || ref->UsesCampaignMovement())
        throw std::invalid_argument("Stale private procession frame");
      ref->RequireCampaignSpatialMutation();
      auto pos = NapiHelper::ExtractNiPoint3(row.Get("pos"), "position");
      auto rot = NapiHelper::ExtractNiPoint3(row.Get("rot"), "angle");
      if (!(std::abs(pos.x) < 100000 && std::abs(pos.y) < 200000 && std::abs(pos.z) < 100000 &&
            std::abs(rot.x) <= 360 && std::abs(rot.y) <= 360 && std::abs(rot.z) <= 360))
        throw std::invalid_argument("Invalid procession coordinates");
      auto before = ref->GetPos();
      moves.push_back({form,pos,rot,chunk(before.x) != chunk(pos.x) || chunk(before.y) != chunk(pos.y)});
    }
    // Reindex the full frame before firing any subscription callbacks.
    auto& grid = *world.GetGrids().at(0x3c).grid;
    for (auto& move : moves) {
      auto* ref = move.form->AsObjectReference();
      ref->SetPosAndAngleSilent(move.pos, move.rot);
      if (move.crossing)
        grid.Move(ref, chunk(move.pos.x), chunk(move.pos.y));
    }
    for (auto& move : moves) {
      auto* ref = move.form->AsObjectReference();
      if (move.crossing && ref->GetWorldInstance() == group->phase &&
          world.LookupFormByIdNoLoad(ref->GetFormId()) == move.form)
        ref->ForceSubscriptionsUpdate();
    }
    return info.Env().Undefined();
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::SetCampaignSceneFacingCapability(
  const Napi::CallbackInfo& info)
{
  if (info.Length() != 1 || (!info[0].IsNull() && !info[0].IsFunction()))
    throw Napi::TypeError::New(info.Env(), "Expected a scene capability callback or null");
  if (info[0].IsNull())
    sceneFacingCapability.Reset();
  else
    sceneFacingCapability = Napi::Persistent(info[0].As<Napi::Function>());
  return info.Env().Undefined();
}

Napi::Value ScampServer::CaptureCampaignActorDialogue(
  const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() != 3)
      throw std::invalid_argument("Expected campaign owner and two NPCs");
    const auto id = ProbeFormId(info[0]);
    if (!StorySaveReady(id))
      throw std::runtime_error("Campaign story save is pending");
    auto& world = partOne->worldState;
    const auto form = world.LookupFormByIdNoLoad(id);
    auto* owner = form ? form->AsActor() : nullptr;
    if (!owner)
      throw std::invalid_argument("Missing campaign owner");
    const auto dialogue =
      ProbeDialogue(*partOne, startupRoutes, info[1], info[2]);
    const auto observation =
      QuestScriptRuntime::CaptureActorDialogue(*owner, dialogue);
    const auto cell = owner->GetCellOrWorld();
    struct Participant
    {
      uint32_t id;
      uint64_t epoch;
      std::weak_ptr<MpForm> form;
    };
    const auto capture = [&](MpActor& actor) {
      return Participant{ actor.GetFormId(), actor.GetWorldInstanceEpoch(),
                          world.LookupFormByIdNoLoad(actor.GetFormId()) };
    };
    const std::array<Participant, 3> participants{ capture(*owner),
                                                   capture(dialogue.actor1),
                                                   capture(dialogue.actor2) };
    // Keep the JS server wrapper alive but never retain the observed actors.
    // The closure cannot be serialized into a client packet or reused after
    // restart.
    const auto wrapper = std::make_shared<Napi::ObjectReference>(
      Napi::Persistent(info.This().As<Napi::Object>()));
    return Napi::Function::New(
      info.Env(),
      [this, wrapper, observation, participants, cell,
       used = false](const Napi::CallbackInfo& call) mutable -> Napi::Value {
        try {
          if (call.Length())
            throw std::invalid_argument(
              "A captured event accepts no arguments");
          const auto stale = [&] {
            return NapiHelper::ParseJson(
              call.Env(),
              nlohmann::json{ { "status", "blocked" },
                              { "blocker",
                                { { "code", "story.stale-event" },
                                  { "detail",
                                    "Story observation was consumed or its "
                                    "participants changed" } } } });
          };
          if (used)
            return stale();
          used = true;
          for (const auto& participant : participants) {
            const auto current =
              partOne->worldState.LookupFormByIdNoLoad(participant.id);
            auto* actor = current ? current->AsActor() : nullptr;
            if (!actor || current != participant.form.lock() ||
                actor->GetWorldInstanceEpoch() != participant.epoch ||
                actor->GetCellOrWorld() != cell)
              return stale();
          }
          return SubmitCampaignActorDialogue(
            call.Env(), participants[0].id, participants[1].id,
            participants[2].id, {}, {}, &observation);
        } catch (const std::exception& e) {
          throw Napi::Error::New(call.Env(), e.what());
        }
      });
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::StartCampaignActorDialogue(
  const Napi::CallbackInfo& info)
{
  try {
    if ((info.Length() != 4 && info.Length() != 5) || !info[3].IsNumber())
      throw std::invalid_argument(
        "Expected campaign owner, two NPCs and game hours");
    std::optional<uint64_t> expectedRevision;
    if (info.Length() == 5) {
      if (!info[4].IsNumber())
        throw std::invalid_argument("Invalid captured story revision");
      const double revision = info[4].As<Napi::Number>().DoubleValue();
      if (!(revision >= 0 && revision <= 9007199254740991.0 &&
            std::floor(revision) == revision))
        throw std::invalid_argument("Invalid captured story revision");
      expectedRevision = static_cast<uint64_t>(revision);
    }
    return SubmitCampaignActorDialogue(
      info.Env(), ProbeFormId(info[0]), ProbeFormId(info[1]),
      ProbeFormId(info[2]), info[3].As<Napi::Number>().DoubleValue(),
      expectedRevision);
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::SubmitCampaignActorDialogue(
  Napi::Env env, uint32_t id, uint32_t firstId, uint32_t secondId,
  std::optional<double> explicitHours, std::optional<uint64_t> revision,
  const CampaignStoryObservation* observation)
{
  if (!StorySaveReady(id))
    throw std::runtime_error("Campaign story save is pending");
  auto& world = partOne->worldState;
  auto lifetime = world.LookupFormByIdNoLoad(id);
  auto* owner = lifetime ? lifetime->AsActor() : nullptr;
  if (!owner)
    throw std::invalid_argument("Missing campaign owner");
  // Keep the event participants alive across storage capability callbacks;
  // the runtime independently validates registration, identity and phase.
  const auto first = world.LookupFormByIdNoLoad(firstId);
  const auto second = world.LookupFormByIdNoLoad(secondId);
  if (!first || !second)
    throw std::invalid_argument("Missing story dialogue participant");
  const auto dialogue =
    ProbeDialogue(*partOne, startupRoutes, Napi::Number::New(env, firstId),
                  Napi::Number::New(env, secondId));
  if (!startupScenes)
    startupScenes.emplace(world.GetEspm().GetBrowser());
  if (!startupScripts)
    startupScripts = QuestScriptRuntime::LoadScripts(world);
  storySaves.emplace(id,
                     nullptr); // a reentrant trusted caller must wait too
  try {
    // The projection system reads the authenticated owner's current release.
    // Direct native callers and servers without timed playback default to v2.
    bool canFace = false;
    if (!sceneFacingCapability.IsEmpty()) {
      const auto capability = sceneFacingCapability.Call({ Napi::Number::New(env, id) });
      canFace = capability.IsBoolean() && capability.As<Napi::Boolean>().Value();
    }
    auto start = QuestScriptRuntime::StartActorDialogue(
      *owner, dialogue, *startupScenes, *startupScripts, explicitHours,
      revision, observation, canFace);
    if (start.receipt)
      storySaves.at(id) = std::move(start.receipt);
    else
      storySaves.erase(id);
    return NapiHelper::ParseJson(env, start.result.dump());
  } catch (...) {
    if (auto found = storySaves.find(id);
        found != storySaves.end() && !found->second)
      storySaves.erase(found);
    throw;
  }
}

Napi::Value ScampServer::PlayerDialogueChoices(const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() != 3 || !info[2].IsArray())
      throw std::invalid_argument(
        "Expected player, private speaker and completed turns");
    auto input = info[2].As<Napi::Array>();
    if (input.Length() > 12)
      throw std::invalid_argument("Invalid player conversation depth");
    std::vector<uint32_t> path;
    for (uint32_t i = 0; i < input.Length(); ++i)
      path.push_back(ProbeFormId(input.Get(i)));
    auto& world = partOne->worldState;
    auto player = world.LookupFormByIdNoLoad(ProbeFormId(info[0]));
    auto speaker = world.LookupFormByIdNoLoad(ProbeFormId(info[1]));
    if (!player || !speaker || !player->AsActor() || !speaker->AsActor() ||
        !StorySaveReady(QuestJournal::Owner(*player->AsActor()).GetFormId()))
      throw std::runtime_error("Player dialogue participants are unavailable");
    return NapiHelper::ParseJson(
      info.Env(),
      QuestScriptRuntime::PlayerDialogueChoices(*player->AsActor(),
                                                *speaker->AsActor(), path)
        .dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::CapturePlayerDialogue(const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() != 3 || !info[2].IsArray())
      throw std::invalid_argument(
        "Expected player, private speaker and server conversation path");
    const auto input = info[2].As<Napi::Array>();
    if (!input.Length() || input.Length() > 12)
      throw std::invalid_argument("Invalid player conversation depth");
    std::vector<uint32_t> history;
    for (uint32_t i = 0; i < input.Length(); ++i)
      history.push_back(ProbeFormId(input.Get(i)));
    auto& world = partOne->worldState;
    auto player = world.LookupFormByIdNoLoad(ProbeFormId(info[0]));
    auto speaker = world.LookupFormByIdNoLoad(ProbeFormId(info[1]));
    if (!player || !speaker || !player->AsActor() || !speaker->AsActor())
      throw std::invalid_argument("Missing private dialogue participants");
    const auto ownerId = QuestJournal::Owner(*player->AsActor()).GetFormId();
    if (!StorySaveReady(ownerId))
      throw std::runtime_error("Player dialogue campaign is saving");
    auto turn = QuestScriptRuntime::CapturePlayerDialogue(
      *player->AsActor(), *speaker->AsActor(), std::move(history));
    auto self = std::make_shared<Napi::ObjectReference>(
      Napi::Persistent(info.This().As<Napi::Object>()));
    auto response = Napi::Object::New(info.Env());
    response.Set("topic", turn.topic);
    if (turn.responseInfo) {
      response.Set("responseInfo", turn.responseInfo);
      response.Set("responseCount", turn.responseCount);
    }
    if (turn.nextInfo) {
      auto next = Napi::Object::New(info.Env());
      next.Set("topic", turn.nextTopic);
      next.Set("info", turn.nextInfo);
      response.Set("continuation", next);
    }
    response.Set("finish",
                 Napi::Function::New(
                   info.Env(),
                   [this, self, ownerId, turn = std::move(turn.finish)](
                     const Napi::CallbackInfo& end) {
                     try {
                       if (end.Length() || !StorySaveReady(ownerId))
                         throw std::runtime_error(
                           "Invalid or pending player dialogue end");
                       storySaves.emplace(ownerId, nullptr);
                       try {
                         const auto receipt = turn();
                         if (receipt)
                           storySaves.at(ownerId) = receipt;
                         else
                           storySaves.erase(ownerId);
                         return Napi::Boolean::New(end.Env(), bool(receipt));
                       } catch (...) {
                         storySaves.erase(ownerId);
                         throw;
                       }
                     } catch (const std::exception& e) {
                       throw Napi::Error::New(end.Env(), e.what());
                     }
                   }));
    return response;
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::GetCampaignStoryHandoff(
  const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() != 1)
      throw std::invalid_argument("Expected campaign owner");
    const auto id = ProbeFormId(info[0]);
    if (!StorySaveReady(id))
      return NapiHelper::ParseJson(info.Env(),
                                   nlohmann::json{ { "status", "saving" } });
    auto lifetime = partOne->worldState.LookupFormByIdNoLoad(id);
    auto* owner = lifetime ? lifetime->AsActor() : nullptr;
    if (!owner)
      throw std::invalid_argument("Missing campaign owner");
    return NapiHelper::ParseJson(
      info.Env(), QuestScriptRuntime::StoryHandoff(*owner).dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::AcknowledgeCampaignStoryHandoff(
  const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() != 2 || !info[1].IsNumber())
      throw std::invalid_argument(
        "Expected campaign owner and scene sequence");
    const auto id = ProbeFormId(info[0]);
    const double sequence = info[1].As<Napi::Number>().DoubleValue();
    if (!(sequence >= 1 && sequence <= 9007199254740991.0 &&
          std::floor(sequence) == sequence))
      throw std::invalid_argument("Invalid story scene sequence");
    if (!StorySaveReady(id))
      throw std::runtime_error("Campaign story save is pending");
    auto lifetime = partOne->worldState.LookupFormByIdNoLoad(id);
    auto* owner = lifetime ? lifetime->AsActor() : nullptr;
    if (!owner)
      throw std::invalid_argument("Missing campaign owner");
    storySaves.emplace(id, nullptr);
    try {
      storySaves.at(id) = QuestScriptRuntime::AcknowledgeStoryHandoff(
        *owner, static_cast<uint64_t>(sequence));
    } catch (...) {
      storySaves.erase(id);
      throw;
    }
    return info.Env().Undefined();
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::ProbeQuestStartup(const Napi::CallbackInfo& info)
{
  try {
    if (info.Length() < 2 || info.Length() > 4)
      throw std::invalid_argument(
        "Expected owner and quest IDs, optionally a SEQ entry or two NPC IDs");
    auto& owner = UnassignedProbeActor(*partOne, info[0]);
    const auto questId = ProbeFormId(info[1]);
    auto& world = partOne->worldState;
    std::optional<QuestScriptRuntime::ActorDialogue> dialogue;
    std::optional<QuestScriptRuntime::SequenceRegistration> registration;
    if (info.Length() == 3) {
      if (!info[2].IsObject())
        throw std::invalid_argument("Expected an offline SEQ registration");
      const auto source = info[2].As<Napi::Object>();
      if (!source.Get("plugin").IsString())
        throw std::invalid_argument("Expected SEQ plugin filename");
      registration = QuestScriptRuntime::SequenceRegistration{
        source.Get("plugin").As<Napi::String>().Utf8Value(),
        ProbeFormId(source.Get("rawId"))
      };
    }
    if (info.Length() == 4)
      dialogue.emplace(
        ProbeDialogue(*partOne, startupRoutes, info[2], info[3]));
    if (!startupScenes)
      startupScenes.emplace(world.GetEspm().GetBrowser());
    if (!startupScripts)
      startupScripts = QuestScriptRuntime::LoadScripts(world);
    const auto report = QuestScriptRuntime::ProbeStartup(
      owner, questId, startupScenes->Find(questId), *startupScripts,
      dialogue ? &*dialogue : nullptr, registration ? &*registration : nullptr);
    return NapiHelper::ParseJson(info.Env(), report.dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::GetCampaignResume(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (info.Length() != 1 || id >= partOne->serverState.userInfo.size())
      throw std::invalid_argument("Invalid getCampaignResume request");
    return NapiHelper::ParseJson(info.Env(),
                                 partOne->GetCampaignResume(id).dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::CaptureCampaignResumeProjection(
  const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (info.Length() != 2 || id >= partOne->serverState.userInfo.size())
      throw std::invalid_argument(
        "Invalid captureCampaignResumeProjection request");
    return NapiHelper::ParseJson(
      info.Env(),
      partOne
        ->CaptureCampaignResumeProjection(
          id, info[1].As<Napi::String>().Utf8Value())
        .dump());
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::CompleteCampaignResume(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (info.Length() != 5 || id >= partOne->serverState.userInfo.size())
      throw std::invalid_argument("Invalid completeCampaignResume request");
    auto ready = info[4].As<Napi::Function>();
    auto guard = [&] {
      if (campaignVisibilityBarrier &&
          campaignVisibilityBarrier->HoldsGate(id))
        throw std::runtime_error("Campaign visibility transition is active");
    };
    guard();
    const bool completed = partOne->CompleteCampaignResume(
      id, info[1].As<Napi::String>().Utf8Value(),
      info[2].As<Napi::String>().Utf8Value(),
      info[3].As<Napi::String>().Utf8Value(), [&] {
        guard();
        ready.Call({});
        guard();
      });
    return Napi::Boolean::New(info.Env(), completed);
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}

Napi::Value ScampServer::DetachCampaignActor(const Napi::CallbackInfo& info)
{
  try {
    const auto id = NapiHelper::ExtractUInt32(info[0], "userId");
    if (info.Length() != 1 || id >= partOne->serverState.userInfo.size())
      throw std::invalid_argument("Invalid detachCampaignActor request");
    return Napi::Boolean::New(info.Env(), partOne->DetachCampaignActor(id));
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), e.what());
  }
}
