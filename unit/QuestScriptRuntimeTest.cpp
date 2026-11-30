#include "QuestScriptRuntime.h"
#include "ActivateMessage.h"
#include "CampaignFrameMessage.h"
#include "CampaignReferenceBinding.h"
#include "CampaignReferenceFactory.h"
#include "CampaignReferenceScripts.h"
#include "CampaignVisibilityBarrier.h"
#include "MessageSerializerFactory.h"
#include "QuestJobRunner.h"
#include "QuestJournal.h"
#include "QuestVmState.h"
#include "TestUtils.hpp"
#include "libespm/QuestLifecycleData.h"
#include "libespm/QuestStartSceneIndex.h"
#include "libespm/StoryEventRouteIndex.h"
#include "papyrus-vm/Reader.h"
#include "papyrus-vm/Utils.h"
#include "papyrus-vm/VirtualMachine.h"
#include "save_storages/ISaveStorage.h"
#include "script_classes/PapyrusDebug.h"
#include "script_objects/CampaignAliasObject.h"
#include "script_objects/CampaignFormObject.h"
#include "script_objects/CampaignQuestObject.h"
#include "script_objects/MpFormGameObject.h"
#include "script_storages/BsaArchiveScriptStorage.h"
#include <fstream>
#include <limits>
#include <slikenet/BitStream.h>
#include <spdlog/sinks/callback_sink.h>
#include <spdlog/sinks/ostream_sink.h>
#include <sstream>
#include <tuple>

extern espm::Loader& GetEspmLoader();

namespace {
constexpr uint32_t kQuest = 0x4e50d;
const char* kStateKey = "4e50d:Skyrim.esm/boyhousefixture";
VarValue Id(const char* name)
{
  return VarValue(VarValue::kType_Identifier, name);
}
struct Fixture
{
  PartOne server;
  espm::QuestScriptData metadata;
  std::shared_ptr<PexScript> fixture = std::make_shared<PexScript>();
  std::shared_ptr<PexScript> quest = std::make_shared<PexScript>();
  std::vector<std::shared_ptr<PexScript>> extraScripts;
  Fixture()
  {
    server.AttachEspm(&GetEspmLoader());
    metadata.version = 5;
    metadata.objectFormat = 2;
    metadata.scripts.push_back({ "BoyhouseFixture", 0, {} });
    metadata.fragments.push_back({ 10, 0, 1, "BoyhouseFixture", "Fragment" });
    metadata.fragments.push_back({ 20, 0, 1, "BoyhouseFixture", "Fragment" });
    fixture->source = "BoyhouseFixture";
    Object object;
    object.NameIndex = fixture->source;
    object.parentClassName = "Quest";
    object.variables.push_back({ "counter", "Int", 0, VarValue(0) });
    FunctionInfo fragment;
    fragment.valid = true;
    fragment.returnType = "None";
    fragment.locals.push_back({ "temp", "None" });
    fragment.code.instructions = {
      { FunctionCode::kOp_IAdd,
        { Id("counter"), Id("counter"), VarValue(1) } },
      { FunctionCode::kOp_CallMethod,
        { VarValue("SetObjectiveDisplayed"), Id("self"), Id("temp"),
          VarValue(2), VarValue(10), VarValue(true) } },
      { FunctionCode::kOp_Return, { VarValue::None() } }
    };
    object.states.push_back({ "", { { "Fragment", fragment } } });
    fixture->objectTable.push_back(object);
    quest->source = "Quest";
    Object base;
    base.NameIndex = "Quest";
    quest->objectTable.push_back(base);
  }
  MpActor& Add(uint32_t id, int32_t profile = -1)
  {
    server.CreateActor(id, { 1, 2, 3 }, 0, 0x3c, profile);
    auto& actor = server.worldState.GetFormAt<MpActor>(id);
    actor.SetPropertyValueDump(QuestJournal::kEnabled,
                               "[\"4e50d:Skyrim.esm\"]", false, false);
    return actor;
  }
  bool Run(MpActor& actor, uint16_t stage = 10, uint32_t questId = kQuest)
  {
    return QuestScriptRuntime::ExecuteStage(actor, questId, stage, metadata,
                                            Scripts());
  }
  std::vector<PexScript::Lazy> Scripts()
  {
    std::vector<PexScript::Lazy> scripts = {
      { fixture->source, [pex = fixture] { return pex; } },
      { quest->source, [pex = quest] { return pex; } }
    };
    for (const auto& script : extraScripts)
      scripts.push_back({ script->source, [script] { return script; } });
    return scripts;
  }
  FunctionInfo& Fragment()
  {
    return fixture->objectTable[0].states[0].functions[0].function;
  }
};
}

TEST_CASE("Quest objects have symmetric campaign-specific Papyrus identities",
          "[Quest][QuestVM]")
{
  const auto record = GetEspmLoader().GetBrowser().LookupById(kQuest);
  CampaignQuestObject a(record, 1), same(record, 1), b(record, 2);
  EspmGameObject global(record);
  REQUIRE(a.EqualsByValue(same));
  REQUIRE_FALSE(a.EqualsByValue(b));
  REQUIRE_FALSE(b.EqualsByValue(a));
  REQUIRE_FALSE(global.EqualsByValue(a));
  REQUIRE_FALSE(a.EqualsByValue(global));
  REQUIRE(std::string(a.GetStringID()) != b.GetStringID());
}

TEST_CASE(
  "Fragments persist isolated variables and duplicate stages do not rerun",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& a = f.Add(0xff000001);
  auto& b = f.Add(0xff000002);
  REQUIRE(f.Run(a));
  REQUIRE(QuestJournal::Get(a, kQuest)["objectives"]["10"]["displayed"] ==
          true);
  REQUIRE(
    QuestJournal::ScriptState(
      a)["scripts"][kStateKey]["values"]["boyhousefixture/counter"]["value"] ==
    1);
  REQUIRE_FALSE(QuestJournal::Snapshot(a).contains("vm"));
  const auto snapshot = QuestJournal::Snapshot(a);
  REQUIRE_FALSE(f.Run(a));
  REQUIRE(QuestJournal::Snapshot(a) == snapshot);
  REQUIRE(f.Run(a, 20));
  REQUIRE(
    QuestJournal::ScriptState(
      a)["scripts"][kStateKey]["values"]["boyhousefixture/counter"]["value"] ==
    2);
  REQUIRE(f.Run(b));
  REQUIRE(
    QuestJournal::ScriptState(
      b)["scripts"][kStateKey]["values"]["boyhousefixture/counter"]["value"] ==
    1);
  Fixture restarted;
  auto& restored = restarted.Add(a.GetFormId());
  auto json = MpChangeForm::ToJson(a.GetChangeForm()).dump();
  simdjson::dom::parser parser;
  auto parsed = parser.parse(json).value();
  restored.ApplyChangeForm(MpChangeForm::JsonToChangeForm(parsed));
  REQUIRE(QuestJournal::ScriptState(restored) == QuestJournal::ScriptState(a));
}

TEST_CASE("Guest fragments update only the owner's script variables",
          "[Quest][QuestVM]")
{
  Fixture f;
  auto& a = f.Add(0xff000001);
  auto& b = f.Add(0xff000002);
  const auto instance =
    "campaign:" + std::to_string(a.GetFormId()) + ":fixture";
  a.SetWorldInstance(instance);
  b.SetWorldInstance(instance);
  REQUIRE(f.Run(b));
  REQUIRE(
    QuestJournal::ScriptState(
      a)["scripts"][kStateKey]["values"]["boyhousefixture/counter"]["value"] ==
    1);
  b.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(b).empty());
  REQUIRE(QuestJournal::Get(b, kQuest)["stage"] == 0);
}

TEST_CASE("Quest reset discards script variables before the next run",
          "[Quest][QuestVM]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", kQuest }, { "op", "reset" } }));
  REQUIRE(QuestJournal::ScriptState(actor).empty());
  REQUIRE(f.Run(actor));
  REQUIRE(
    QuestJournal::ScriptState(actor)["scripts"][kStateKey]["values"]
                                    ["boyhousefixture/counter"]["value"] == 1);
}

TEST_CASE(
  "Conditional log fragments read the host history while a guest visits",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& owner = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  // MQ102 stage 10 has one unconditional entry and two GetStageDone branches.
  f.metadata.fragments.push_back({ 10, 1, 1, "BoyhouseFixture", "Fragment" });
  f.metadata.fragments.push_back({ 10, 2, 1, "BoyhouseFixture", "Fragment" });
  owner.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"4e50d:Skyrim.esm\",\"2bf9c:Skyrim.esm\"]",
                             false, false);
  REQUIRE(QuestJournal::Apply(
    owner, { { "quest", 0x2bf9c }, { "op", "setStage" }, { "index", 10 } }));
  const auto instance =
    "campaign:" + std::to_string(owner.GetFormId()) + ":fixture";
  owner.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest));
  REQUIRE(
    QuestJournal::ScriptState(owner)["scripts"][kStateKey]["values"]
                                    ["boyhousefixture/counter"]["value"] == 2);
  guest.SetWorldInstance("");
  REQUIRE(f.Run(guest));
  REQUIRE(
    QuestJournal::ScriptState(guest)["scripts"][kStateKey]["values"]
                                    ["boyhousefixture/counter"]["value"] == 1);
}

TEST_CASE("Runaway fragments roll back and do not poison later executions",
          "[Quest][QuestVM]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  const auto before = QuestJournal::Snapshot(actor);
  const auto original = f.Fragment().code.instructions.back();
  f.Fragment().code.instructions.back() = { FunctionCode::kOp_Jump,
                                            { VarValue(0) } };
  REQUIRE_THROWS_WITH(f.Run(actor),
                      Catch::Matchers::ContainsSubstring("quota exceeded"));
  REQUIRE(QuestJournal::Snapshot(actor) == before);
  f.Fragment().code.instructions.back() = original;
  REQUIRE(f.Run(actor));
}

TEST_CASE(
  "Property writes persist on the intended script and None never aliases self",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  Object::PropInfo property;
  property.name = "Count";
  property.type = "Int";
  property.flags = 7;
  property.autoVarName = "counter";
  f.fixture->objectTable[0].properties.push_back(property);
  auto& code = f.Fragment().code.instructions;
  code.insert(code.end() - 1,
              { FunctionCode::kOp_PropSet,
                { VarValue("Count"), Id("self"), VarValue(42) } });
  REQUIRE(f.Run(actor));
  REQUIRE(QuestJournal::ScriptState(
            actor)["scripts"][kStateKey]["values"]["boyhousefixture/counter"]
                  ["value"] == 42);
  const auto before = QuestJournal::Snapshot(actor);
  f.Fragment().locals.push_back({ "target", "Quest" });
  code[2].args[1] = Id("target");
  REQUIRE_THROWS_WITH(f.Run(actor, 20),
                      Catch::Matchers::ContainsSubstring("property target"));
  REQUIRE(QuestJournal::Snapshot(actor) == before);
}

TEST_CASE("Fragments keep shared arrays across saved campaign reloads",
          "[Quest][QuestVM]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  auto& object = f.fixture->objectTable[0];
  object.variables.push_back({ "a", "Int[]", 0, VarValue::None() });
  object.variables.push_back({ "b", "Int[]", 0, VarValue::None() });
  auto& code = f.Fragment().code.instructions;
  code = { { FunctionCode::kOp_ArrayCreate, { Id("a"), VarValue(2) } },
           { FunctionCode::kOp_ArraySetElement,
             { Id("a"), VarValue(0), VarValue(7) } },
           { FunctionCode::kOp_Assign, { Id("b"), Id("a") } },
           { FunctionCode::kOp_Return, { VarValue::None() } } };
  REQUIRE(f.Run(actor));

  Fixture restarted;
  auto& restored = restarted.Add(actor.GetFormId());
  const auto dump = MpChangeForm::ToJson(actor.GetChangeForm()).dump();
  simdjson::dom::parser parser;
  auto parsed = parser.parse(dump).value();
  restored.ApplyChangeForm(MpChangeForm::JsonToChangeForm(parsed));
  restarted.fixture = f.fixture;
  restarted.Fragment().code.instructions = {
    { FunctionCode::kOp_ArraySetElement,
      { Id("a"), VarValue(0), VarValue(8) } },
    { FunctionCode::kOp_ArrayGetElement,
      { Id("counter"), Id("b"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  REQUIRE(restarted.Run(restored, 20));
  const auto saved = QuestJournal::ScriptState(restored);
  REQUIRE(saved["scripts"][kStateKey]["values"]["boyhousefixture/counter"]
               ["value"] == 8);
  REQUIRE(saved["arrays"].size() == 1);
  // A failed later fragment must not leak an in-memory heap mutation.
  const auto before =
    restored.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  restarted.metadata.fragments.push_back(
    { 100, 0, 1, "BoyhouseFixture", "Fragment" });
  restarted.Fragment().code.instructions.insert(
    restarted.Fragment().code.instructions.end() - 1,
    { FunctionCode::kOp_CallMethod,
      { VarValue("UnsupportedNative"), Id("self"), Id("temp"),
        VarValue(0) } });
  restarted.Fragment().code.instructions[0].args[2] = VarValue(99);
  REQUIRE_THROWS(restarted.Run(restored, 100));
  REQUIRE(restored.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
}

TEST_CASE(
  "Native failure after a fragment mutation rolls back journal and variables",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& a = f.Add(0xff000001);
  const auto before = QuestJournal::Snapshot(a);
  auto& code = f.Fragment().code.instructions;
  code.insert(code.end() - 1,
              { FunctionCode::kOp_CallMethod,
                { VarValue("UnsupportedNative"), Id("self"), Id("temp"),
                  VarValue(0) } });
  REQUIRE_THROWS(f.Run(a));
  REQUIRE(QuestJournal::Snapshot(a) == before);
  REQUIRE(QuestJournal::ScriptState(a).empty());
  code.erase(code.end() - 2);
  REQUIRE(f.Run(a));
}

TEST_CASE(
  "Missing bindings and unsupported lifecycle calls cannot silently complete",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& a = f.Add(0xff000001);
  const auto before = QuestJournal::Snapshot(a);
  f.metadata.fragments[0].function = "MissingFragment";
  REQUIRE_THROWS(f.Run(a));
  REQUIRE(QuestJournal::Snapshot(a) == before);
  f.metadata.fragments[0].function = "Fragment";
  f.Fragment().code.instructions[1] = { FunctionCode::kOp_CallMethod,
                                        { VarValue("Stop"), Id("self"),
                                          Id("temp"), VarValue(0) } };
  REQUIRE_THROWS(f.Run(a));
  REQUIRE(QuestJournal::Snapshot(a) == before);
  f.metadata.scripts[0].name = "MissingPex";
  REQUIRE_THROWS(f.Run(a));
  REQUIRE(QuestJournal::Snapshot(a) == before);
}

TEST_CASE(
  "Quest transactions reject context changes and cross-campaign writes",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& a = f.Add(0xff000001);
  auto& b = f.Add(0xff000002);
  const auto before = QuestJournal::Snapshot(a);
  REQUIRE_THROWS(QuestJournal::Atomic(a, [&] {
    QuestJournal::Apply(a, { { "quest", kQuest }, { "op", "start" } });
    QuestJournal::Apply(b, { { "quest", kQuest }, { "op", "start" } });
  }));
  REQUIRE(QuestJournal::Snapshot(a) == before);
  REQUIRE_THROWS(QuestJournal::Atomic(a, [&] {
    QuestJournal::Apply(a, { { "quest", kQuest }, { "op", "start" } });
    a.SetWorldInstance("campaign:4278190081:fixture");
  }));
  REQUIRE(QuestJournal::Get(a, kQuest)["running"] == false);
  REQUIRE_THROWS(QuestJournal::SetScriptState(a, nlohmann::json::object()));
}

TEST_CASE(
  "Owned original quest fragment runs through VMAD and compressed PEX storage",
  "[Quest][QuestVM][OwnedFragment]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  auto storage = std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str());
  f.server.worldState.AttachScriptStorage(storage);
  const auto before = QuestJournal::Snapshot(actor);
  REQUIRE_THROWS_WITH(
    QuestScriptRuntime::ExecuteStage(actor, kQuest, 10),
    Catch::Matchers::ContainsSubstring("adapter is not enabled"));
  REQUIRE(QuestJournal::Snapshot(actor) == before);
  const auto record =
    f.server.worldState.GetEspm().GetBrowser().LookupById(kQuest);
  const auto data = espm::QuestScriptData::Read(
    record.rec, f.server.worldState.GetEspmCache());
  REQUIRE(std::count_if(data.fragments.begin(), data.fragments.end(),
                        [](const auto& f) { return f.stage == 100; }) > 0);
  REQUIRE(QuestScriptRuntime::ExecuteStage(actor, kQuest, 100));
  REQUIRE(QuestJournal::Get(actor, kQuest)["stage"] == 100);
  REQUIRE_FALSE(QuestJournal::ScriptState(actor).empty());

  // An original fragment with a visible journal effect, executed by a guest.
  const uint32_t objectiveQuest = 0x2d512;
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"4e50d:Skyrim.esm\",\"2d512:Skyrim.esm\"]",
                             false, false);
  auto& guest = f.Add(0xff000002);
  const auto instance =
    "campaign:" + std::to_string(actor.GetFormId()) + ":fixture";
  actor.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(QuestScriptRuntime::ExecuteStage(guest, objectiveQuest, 5));
  REQUIRE(QuestJournal::Get(
            actor, objectiveQuest)["objectives"]["5"]["displayed"] == true);
  const auto progress = QuestJournal::Snapshot(actor);
  REQUIRE_FALSE(QuestScriptRuntime::ExecuteStage(guest, objectiveQuest, 5));
  REQUIRE(QuestJournal::Snapshot(actor) == progress);
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::Get(guest, objectiveQuest)["objectives"].empty());
}

TEST_CASE("Reusing a character ID cannot receive an old quest transaction",
          "[Quest][QuestVM]")
{
  Fixture f;
  const uint32_t id = 0xff000001;
  auto& actor = f.Add(id);
  REQUIRE_THROWS_WITH(
    QuestJournal::Atomic(
      actor,
      [&] {
        QuestJournal::Apply(actor, { { "quest", kQuest }, { "op", "start" } });
        f.server.worldState.DestroyForm(id);
        f.Add(id);
      }),
    Catch::Matchers::ContainsSubstring("context changed"));
  REQUIRE(QuestJournal::Snapshot(
            f.server.worldState.GetFormAt<MpActor>(id))["quests"]
            .empty());
}

TEST_CASE("PEX reader rejects truncation and malformed headers instead of "
          "reading past input",
          "[Quest][QuestVM]")
{
  std::ifstream stream(std::filesystem::path(TEST_PEX_DIR) / "quest.pex",
                       std::ios::binary);
  REQUIRE(stream.good());
  const std::vector<uint8_t> bytes{ std::istreambuf_iterator<char>(stream),
                                    std::istreambuf_iterator<char>() };
  REQUIRE(Reader(std::vector<std::vector<uint8_t>>{ bytes })
            .GetSourceStructures()
            .size() == 1);
  for (const size_t size : { size_t(0), size_t(8), size_t(16),
                             bytes.size() / 2, bytes.size() - 1 }) {
    std::vector<uint8_t> truncated(bytes.begin(), bytes.begin() + size);
    REQUIRE_THROWS(Reader(std::vector<std::vector<uint8_t>>{ truncated }));
  }
  auto bad = bytes;
  bad[0] = 0;
  REQUIRE_THROWS(Reader(std::vector<std::vector<uint8_t>>{ bad }));
}

TEST_CASE("PEX without debug info keeps parameters separate from locals",
          "[Quest][QuestVM]")
{
  std::vector<uint8_t> bytes;
  auto number = [&](uint64_t value, unsigned width) {
    for (unsigned i = width; i > 0; --i)
      bytes.push_back(uint8_t(value >> ((i - 1) * 8)));
  };
  auto string = [&](const std::string& value) {
    number(value.size(), 2);
    bytes.insert(bytes.end(), value.begin(), value.end());
  };
  number(0xfa57c0de, 4);
  number(3, 1);
  number(2, 1);
  number(1, 2);
  number(0, 8);
  string("Fixture.psc");
  string("");
  string("");
  const std::vector<std::string> strings = { "Fixture", "",        "None",
                                             "Int",     "Example", "argument",
                                             "local" };
  number(strings.size(), 2);
  for (const auto& value : strings)
    string(value);
  number(0, 1); // no debug info, so no timestamp/function table follows
  number(0, 2); // user flags
  number(1, 2); // objects
  number(0, 2); // object name
  const auto objectSize = bytes.size();
  number(0, 4);
  number(1, 2);
  number(1, 2);
  number(0, 4);
  number(1, 2); // parent, docs, flags, state
  number(0, 2);
  number(0, 2);
  number(1, 2); // variables, properties, states
  number(1, 2);
  number(1, 2);
  number(4, 2); // state name, functions, function name
  number(2, 2);
  number(1, 2);
  number(0, 4);
  number(0, 1); // return, docs, flags
  number(1, 2);
  number(5, 2);
  number(3, 2); // one Int parameter
  number(1, 2);
  number(6, 2);
  number(3, 2); // one Int local
  number(1, 2);
  number(FunctionCode::kOp_Return, 1);
  number(0, 1);
  const auto size = bytes.size() - objectSize;
  for (unsigned i = 0; i < 4; ++i)
    bytes[objectSize + i] = uint8_t(size >> ((3 - i) * 8));
  const auto parsed = Reader(std::vector<std::vector<uint8_t>>{ bytes })
                        .GetSourceStructures()
                        .at(0);
  const auto& function =
    parsed->objectTable.at(0).states.at(0).functions.at(0).function;
  REQUIRE(function.params.size() == 1);
  REQUIRE(function.params.at(0).name == "argument");
  REQUIRE(function.locals.size() == 1);
  REQUIRE(function.locals.at(0).name == "local");
}

TEST_CASE("Owned vanilla PEX files parse after archive decompression",
          "[Quest][QuestVM][OwnedPex]")
{
  const auto path = std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa";
  BsaArchiveScriptStorage storage(path.string().c_str());
  const auto& names = storage.ListScripts(false);
  REQUIRE(names.size() > 1000);
  for (const auto& name : names) {
    INFO("script=" << name.c_str());
    const auto bytes = storage.GetScriptPex(name.c_str());
    const auto parsed =
      Reader(std::vector<std::vector<uint8_t>>{ bytes }).GetSourceStructures();
    REQUIRE(parsed.size() == 1);
    REQUIRE(parsed.front()->objectTable.size() == 1);
    const auto hash = parsed.front()->ExecutionHash();
    REQUIRE(hash.size() == 64);
    REQUIRE(hash.find_first_not_of("0123456789abcdef") == std::string::npos);
  }
}

TEST_CASE(
  "Nested original stages execute once in the same campaign transaction",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& host = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  const auto instance =
    "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
  host.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  // Both 10 and 20 call 20. The second call observes the in-transaction
  // visited stage and returns false; it must neither recurse forever nor run
  // twice.
  auto& code = f.Fragment().code.instructions;
  code.insert(code.end() - 1,
              { FunctionCode::kOp_CallMethod,
                { VarValue("SetStage"), Id("self"), Id("temp"), VarValue(1),
                  VarValue(20) } });
  REQUIRE(f.Run(guest));
  const auto journal = QuestJournal::Get(host, kQuest);
  REQUIRE(journal["stages"] == nlohmann::json::array({ 10, 20 }));
  REQUIRE(
    QuestJournal::ScriptState(host)["scripts"][kStateKey]["values"]
                                   ["boyhousefixture/counter"]["value"] == 2);
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::Get(guest, kQuest)["stages"].empty());
  REQUIRE(QuestJournal::ScriptState(guest).empty());
}

TEST_CASE("Failure after a nested stage rolls back every stage and variable",
          "[Quest][QuestVM]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  auto& object = f.fixture->objectTable[0];
  auto parent = f.Fragment();
  parent.code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("SetCurrentStageID"), Id("self"), Id("temp"), VarValue(1),
        VarValue(20) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("UnsupportedNative"), Id("self"), Id("temp"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  object.states[0].functions.push_back({ "Parent", parent });
  f.metadata.fragments[0].function = "Parent";
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_THROWS(f.Run(actor));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(QuestJournal::Get(actor, kQuest)["stages"].empty());
  REQUIRE(QuestJournal::ScriptState(actor).empty());
  // The failed transaction cannot poison the next VM.
  object.states[0].functions.back().function.code.instructions.erase(
    object.states[0].functions.back().function.code.instructions.begin() + 1);
  REQUIRE(f.Run(actor));
  REQUIRE(QuestJournal::Get(actor, kQuest)["stages"] ==
          nlohmann::json::array({ 10, 20 }));
}

TEST_CASE("Nested stages validate indices without recording partial progress",
          "[Quest][QuestVM]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  auto& code = f.Fragment().code.instructions;
  const auto index = GENERATE(-1, 65536, 65535);
  code.insert(code.end() - 1,
              { FunctionCode::kOp_CallMethod,
                { VarValue("SetStage"), Id("self"), Id("temp"), VarValue(1),
                  VarValue(index) } });
  REQUIRE_THROWS(f.Run(actor));
  REQUIRE(QuestJournal::Get(actor, kQuest)["stages"].empty());
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE(
  "Nested stages can advance a different quest without losing atomicity",
  "[Quest][QuestVM]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  // An owned helper quest with actual stages and no fragments/aliases.
  constexpr uint32_t other = 0xc07c1;
  espm::QuestScriptValue value;
  value.type = 1;
  value.formId = other;
  f.metadata.scripts[0].properties.push_back({ "Target", 1, value });
  f.fixture->objectTable[0].variables.push_back(
    { "::Target_var", "Quest", 0, VarValue::None() });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("SetStage"), Id("::Target_var"), Id("temp"), VarValue(1),
        VarValue(100) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("UnsupportedNative"), Id("self"), Id("temp"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  // Another quest is not automatically opted in by a script reference.
  REQUIRE_THROWS_WITH(
    f.Run(actor),
    Catch::Matchers::ContainsSubstring("adapter is not enabled"));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"4e50d:Skyrim.esm\",\"c07c1:Skyrim.esm\"]",
                             false, false);
  REQUIRE_THROWS_WITH(f.Run(actor),
                      Catch::Matchers::ContainsSubstring("UnsupportedNative"));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(QuestJournal::Get(actor, other)["stages"].empty());
  f.Fragment().code.instructions.erase(f.Fragment().code.instructions.begin() +
                                       1);
  REQUIRE(f.Run(actor));
  REQUIRE(QuestJournal::Get(actor, other)["stages"] ==
          nlohmann::json::array({ 100 }));
  REQUIRE(QuestJournal::Get(actor, kQuest)["stages"] ==
          nlohmann::json::array({ 10 }));
}

namespace {
constexpr uint32_t kGlobal = 0x17424; // DA16ErandurCheckpoint, default 0.
const char* kGlobalKey = "17424:Skyrim.esm";
void GlobalFixture(Fixture& f)
{
  espm::QuestScriptValue value;
  value.type = 1;
  value.formId = kGlobal;
  f.metadata.scripts[0].properties.push_back({ "Checkpoint", 1, value });
  f.fixture->objectTable[0].variables.push_back(
    { "::Checkpoint_var", "GlobalVariable", 0, VarValue::None() });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetValueInt"), Id("::Checkpoint_var"), Id("counter"),
        VarValue(0) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("Mod"), Id("::Checkpoint_var"), Id("temp"), VarValue(1),
        VarValue(5.0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
}
}

TEST_CASE(
  "Global variables persist per campaign and guest writes use the owner",
  "[Quest][QuestVM][QuestGlobals]")
{
  Fixture f;
  GlobalFixture(f);
  auto& host = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  const auto instance =
    "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
  host.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest));
  REQUIRE(QuestJournal::ScriptState(host)["globals"][kGlobalKey] == 5.0);
  REQUIRE(
    QuestJournal::ScriptState(host)["scripts"][kStateKey]["values"]
                                   ["boyhousefixture/counter"]["value"] == 0);
  REQUIRE(f.Run(guest, 20));
  REQUIRE(QuestJournal::ScriptState(host)["globals"][kGlobalKey] == 10.0);
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest).empty());
  REQUIRE(f.Run(guest));
  REQUIRE(QuestJournal::ScriptState(guest)["globals"][kGlobalKey] == 5.0);
  REQUIRE(QuestJournal::ScriptState(host)["globals"][kGlobalKey] == 10.0);
  REQUIRE_FALSE(QuestJournal::Snapshot(host).contains("globals"));
}

TEST_CASE(
  "Character reload keeps campaign globals and global object properties",
  "[Quest][QuestVM][QuestGlobals]")
{
  Fixture f;
  GlobalFixture(f);
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  Fixture restarted;
  restarted.fixture = f.fixture;
  restarted.metadata = f.metadata;
  auto& restored = restarted.Add(actor.GetFormId());
  const auto dump = MpChangeForm::ToJson(actor.GetChangeForm()).dump();
  simdjson::dom::parser parser;
  auto parsed = parser.parse(dump).value();
  restored.ApplyChangeForm(MpChangeForm::JsonToChangeForm(parsed));
  REQUIRE(restarted.Run(restored, 20));
  REQUIRE(QuestJournal::ScriptState(restored)["globals"][kGlobalKey] == 10.0);
  REQUIRE(QuestJournal::ScriptState(
            restored)["scripts"][kStateKey]["values"]
                     ["boyhousefixture/counter"]["value"] == 5);
}

TEST_CASE("Quest reset leaves campaign global effects intact",
          "[Quest][QuestVM][QuestGlobals]")
{
  Fixture f;
  GlobalFixture(f);
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", kQuest }, { "op", "reset" } }));
  REQUIRE(QuestJournal::ScriptState(actor)["scripts"].empty());
  REQUIRE(QuestJournal::ScriptState(actor)["globals"][kGlobalKey] == 5.0);
  REQUIRE(f.Run(actor));
  REQUIRE(QuestJournal::ScriptState(actor)["globals"][kGlobalKey] == 10.0);
}

TEST_CASE("Failed fragments cannot change saved campaign globals",
          "[Quest][QuestVM][QuestGlobals]")
{
  Fixture f;
  GlobalFixture(f);
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  auto& code = f.Fragment().code.instructions;
  code.insert(code.end() - 1,
              { FunctionCode::kOp_CallMethod,
                { VarValue("UnsupportedNative"), Id("self"), Id("temp"),
                  VarValue(0) } });
  REQUIRE_THROWS(f.Run(actor, 20));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
}


TEST_CASE("Original Winterhold Value property updates the campaign reset day",
          "[Quest][QuestVM][QuestGlobals][espm]")
{
  Fixture f;
  f.server.worldState.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa").string().c_str()));
  auto& owner = f.Add(0xff006970);
  auto& stranger = f.Add(0xff006971);
  constexpr uint32_t quest = 0x5d2e9;
  owner.SetPropertyValueDump(QuestJournal::kEnabled,
                             R"(["5d2e9:Skyrim.esm"])", false, false);
  const auto before = QuestJournal::ScriptState(stranger);

  // FreeformWinterholdCollegeA stage 200 reads GameDaysPassed.Value (= 1)
  // and writes FreeformCollegeAReset.Value three days later.
  REQUIRE(QuestScriptRuntime::ExecuteStage(owner, quest, 200));
  const auto globals = QuestJournal::ScriptState(owner).at("globals");
  CHECK(globals.at("5d2eb:Skyrim.esm") == 4);
  CHECK_FALSE(globals.contains("39:Skyrim.esm"));
  CHECK(QuestJournal::Get(owner, quest).at("completed") == true);
  CHECK(QuestJournal::ScriptState(stranger) == before);
  const auto journal = QuestJournal::Snapshot(owner);
  CHECK_FALSE(QuestScriptRuntime::ExecuteStage(owner, quest, 200));
  CHECK(QuestJournal::Snapshot(owner) == journal);
}

TEST_CASE("Original TGJarl fragment changes Balgruuf's relationship only for "
          "its campaign",
          "[Quest][QuestVM][QuestRelationship][espm]")
{
  Fixture f;
  auto& world = f.server.worldState;
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  auto& owner = f.Add(0xff006972);
  auto& independent = f.Add(0xff006973);
  owner.RegisterProfileId(57);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":palace");
  constexpr uint32_t quest = 0x10e3e9, original = 0x1a677;
  owner.SetPropertyValueDump(QuestJournal::kEnabled,
                             R"(["10e3e9:Skyrim.esm"])", false, false);
  CampaignReferenceFactory::Ensure(owner, { original }, 1);
  REQUIRE(
    QuestJournal::Apply(owner, { { "quest", quest }, { "op", "start" } }));
  QuestVmState vm(QuestJournal::ScriptState(owner), {}, {});
  vm.SetAliasBinding("10e3e9:Skyrim.esm/alias:0", "1a677:Skyrim.esm");
  QuestJournal::Atomic(
    owner, [&] { QuestJournal::SetScriptState(owner, vm.Save()); });
  REQUIRE(QuestScriptRuntime::ExecuteStage(owner, quest, 10));
  QuestVmState updated(QuestJournal::ScriptState(owner), {}, {});
  const auto rank = updated.GetPlayerRelationship("13bbd:Skyrim.esm");
  REQUIRE(rank.has_value());
  CHECK(*rank == 2);
  QuestVmState other(QuestJournal::ScriptState(independent), {}, {});
  CHECK_FALSE(other.GetPlayerRelationship("13bbd:Skyrim.esm").has_value());
  REQUIRE_THROWS(updated.SetPlayerRelationship("13bbd:Skyrim.esm", 5));
  CHECK(world.GetEspm().GetBrowser().GetPlayerRelationshipRank(0x13bbd) == 0);
  CHECK(world.GetEspm().GetBrowser().GetPlayerRelationshipRank(0x2001f) == 1);
  CHECK(world.GetEspm().GetBrowser().GetPlayerRelationshipRank(0xa2c8c) == 3);
}

TEST_CASE(
  "The campaign player and private NPC read the same relationship rank",
  "[Quest][QuestVM][QuestRelationship][espm]")
{
  Fixture f;
  auto& world = f.server.worldState;
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  auto& host = f.Add(0xff006974);
  auto& guest = f.Add(0xff006975);
  host.RegisterProfileId(58);
  guest.RegisterProfileId(59);
  const auto phase =
    "campaign:" + std::to_string(host.GetFormId()) + ":palace";
  host.SetWorldInstance(phase);
  guest.SetWorldInstance(phase);
  CampaignReferenceFactory::Ensure(host, { 0x1a677 }, 1);
  for (const auto& [name, id] : std::map<std::string, uint32_t>{
         { "Player", 0x14 }, { "Jarl", 0x1a677 } }) {
    espm::QuestScriptValue value;
    value.type = 1;
    value.formId = id;
    f.metadata.scripts[0].properties.push_back({ name, 1, value });
    f.fixture->objectTable[0].variables.push_back(
      { "::" + name + "_var", "Actor", 0, VarValue::None() });
  }
  auto scripts = QuestScriptRuntime::LoadScripts(world);
  scripts.push_back(f.Scripts().front());
  auto& code = f.Fragment().code.instructions;
  code = { { FunctionCode::kOp_CallMethod,
             { VarValue("SetRelationshipRank"), Id("::Jarl_var"), Id("temp"),
               VarValue(2), Id("::Player_var"), VarValue(-2) } },
           { FunctionCode::kOp_CallMethod,
             { VarValue("GetRelationshipRank"), Id("::Player_var"),
               Id("counter"), VarValue(1), Id("::Jarl_var") } },
           { FunctionCode::kOp_Return, { VarValue::None() } } };
  const auto run = [&](uint16_t stage) {
    return QuestScriptRuntime::ExecuteStage(guest, kQuest, stage, f.metadata,
                                            scripts);
  };
  REQUIRE(run(10));
  const auto saved = QuestJournal::ScriptState(host);
  CHECK(saved.at("playerRelationships").at("13bbd:Skyrim.esm") == -2);
  CHECK(saved.at("scripts")
          .at(kStateKey)
          .at("values")
          .at("boyhousefixture/counter")
          .at("value") == -2);
  code.front().args.back() = VarValue(5);
  REQUIRE_THROWS(run(20));
  CHECK(QuestJournal::ScriptState(host) == saved);
  guest.SetWorldInstance("");
  CHECK_FALSE(
    QuestJournal::ScriptState(guest).contains("playerRelationships"));
}

TEST_CASE("Global value natives preserve float and integer calling semantics",
          "[Quest][QuestVM][QuestGlobals]")
{
  Fixture f;
  GlobalFixture(f);
  auto& actor = f.Add(0xff000001);
  auto& code = f.Fragment().code.instructions;
  code = { { FunctionCode::kOp_CallMethod,
             { VarValue("SetValue"), Id("::Checkpoint_var"), Id("temp"),
               VarValue(1), VarValue(12.75) } },
           { FunctionCode::kOp_CallMethod,
             { VarValue("GetValueInt"), Id("::Checkpoint_var"), Id("counter"),
               VarValue(0) } },
           { FunctionCode::kOp_Return, { VarValue::None() } } };
  REQUIRE(f.Run(actor));
  REQUIRE(QuestJournal::ScriptState(actor)["globals"][kGlobalKey] == 12.75);
  REQUIRE(QuestJournal::ScriptState(
            actor)["scripts"][kStateKey]["values"]["boyhousefixture/counter"]
                  ["value"] == 12);
  code[0].args[0] = VarValue("SetValueInt");
  code[0].args[4] = VarValue(-4);
  code[1].args[0] = VarValue("GetValue");
  REQUIRE(f.Run(actor, 20));
  REQUIRE(QuestJournal::ScriptState(actor)["globals"][kGlobalKey] == -4.0);
}

TEST_CASE("Invalid global values roll back the entire stage",
          "[Quest][QuestVM][QuestGlobals]")
{
  Fixture f;
  GlobalFixture(f);
  auto& actor = f.Add(0xff000001);
  auto& code = f.Fragment().code.instructions;
  SECTION("wrong argument type")
  {
    code[1].args[4] = VarValue(true);
  }
  SECTION("nonfinite value")
  {
    code[1].args[4] = VarValue(std::numeric_limits<double>::infinity());
  }
  SECTION("float32 overflow")
  {
    code[1].args[4] = VarValue(1e100);
  }
  REQUIRE_THROWS(f.Run(actor));
  REQUIRE(QuestJournal::Get(actor, kQuest)["stages"].empty());
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE(
  "Original global conditions see writes from earlier nested fragments",
  "[Quest][QuestVM][QuestGlobals]")
{
  Fixture f;
  GlobalFixture(f);
  constexpr uint32_t quest = 0x4a37b; // DA08: stage 60 branches on 216a9.
  f.metadata.scripts[0].properties[0].value.formId = 0x216a9;
  f.metadata.fragments = { { 10, 0, 1, "BoyhouseFixture", "Parent" },
                           { 60, 0, 1, "BoyhouseFixture", "One" },
                           { 60, 1, 1, "BoyhouseFixture", "Zero" } };
  auto& functions = f.fixture->objectTable[0].states[0].functions;
  const auto branch = GENERATE(0, 1);
  auto parent = f.Fragment();
  parent.code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("SetValue"), Id("::Checkpoint_var"), Id("temp"), VarValue(1),
        VarValue(double(branch)) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("SetStage"), Id("self"), Id("temp"), VarValue(1),
        VarValue(60) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  auto one = f.Fragment(), zero = f.Fragment();
  one.code.instructions = {
    { FunctionCode::kOp_Assign, { Id("counter"), VarValue(11) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  zero.code.instructions = {
    { FunctionCode::kOp_Assign, { Id("counter"), VarValue(22) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  functions.push_back({ "Parent", parent });
  functions.push_back({ "One", one });
  functions.push_back({ "Zero", zero });
  auto& owner = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  owner.SetPropertyValueDump(QuestJournal::kEnabled, "[\"4a37b:Skyrim.esm\"]",
                             false, false);
  const auto instance =
    "campaign:" + std::to_string(owner.GetFormId()) + ":fixture";
  owner.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest, 10, quest));
  const auto state = QuestJournal::ScriptState(owner);
  REQUIRE(state["globals"]["216a9:Skyrim.esm"] == branch);
  REQUIRE(state["scripts"]["4a37b:Skyrim.esm/boyhousefixture"]["values"]
               ["boyhousefixture/counter"]["value"] == (branch ? 11 : 22));
  REQUIRE(QuestJournal::Get(owner, quest)["completed"] == true);
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest).empty());
}

namespace {
void BaseScripts(Fixture& f)
{
  f.quest->objectTable[0].parentClassName = "Form";
  for (const auto& [name, parent] :
       std::vector<std::pair<std::string, std::string>>{
         { "Form", "" },
         { "ObjectReference", "Form" },
         { "Actor", "ObjectReference" },
         { "ActorBase", "Form" },
         { "Alias", "" },
         { "ReferenceAlias", "Alias" },
         { "LocationAlias", "Alias" },
         { "Location", "Form" },
         { "Scene", "Form" },
         { "TopicInfo", "Form" } }) {
    auto script = std::make_shared<PexScript>();
    script->source = name;
    Object object;
    object.NameIndex = name;
    object.parentClassName = parent;
    script->objectTable.push_back(object);
    f.extraScripts.push_back(script);
  }
}
void AddOwnedScript(Fixture& f, const std::string& name)
{
  BsaArchiveScriptStorage storage(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str());
  storage.ListScripts(false);
  auto scripts = Reader(std::vector<std::vector<uint8_t>>{
                          storage.GetScriptPex(name.c_str()) })
                   .GetSourceStructures();
  REQUIRE(scripts.size() == 1);
  scripts.front()->source = name;
  f.extraScripts.push_back(scripts.front());
}
void AliasProperty(Fixture& f, uint32_t quest = kQuest, uint16_t alias = 4)
{
  BaseScripts(f);
  espm::QuestScriptValue value;
  value.type = 1;
  value.formId = quest;
  value.alias = alias;
  f.metadata.scripts[0].properties.push_back({ "Target", 1, value });
  f.fixture->objectTable[0].variables.push_back(
    { "::Target_var", "ReferenceAlias", 0, VarValue::None() });
  f.fixture->objectTable[0].variables.push_back(
    { "bound", "ObjectReference", 0, VarValue::None() });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetReference"), Id("::Target_var"), Id("bound"),
        VarValue(0) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetFormID"), Id("bound"), Id("counter"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
}
int32_t Counter(MpActor& actor)
{
  return QuestJournal::ScriptState(actor)["scripts"][kStateKey]["values"]
                                         ["boyhousefixture/counter"]["value"]
                                           .get<int32_t>();
}
void RestoreCharacter(MpActor& from, MpActor& to)
{
  const auto dump = MpChangeForm::ToJson(from.GetChangeForm()).dump();
  simdjson::dom::parser parser;
  auto parsed = parser.parse(dump).value();
  to.ApplyChangeForm(MpChangeForm::JsonToChangeForm(parsed));
}
}

TEST_CASE(
  "Campaign forms and aliases have symmetric owner-specific identities",
  "[Quest][QuestAliases]")
{
  const auto record = GetEspmLoader().GetBrowser().LookupById(0x1a677);
  CampaignFormObject a(record, 1, 0x1a677), same(record, 1, 0x1a677),
    other(record, 2, 0x1a677), player({}, 1, 0x14), guestPlayer({}, 2, 0x14);
  EspmGameObject shared(record);
  REQUIRE(a.EqualsByValue(same));
  REQUIRE_FALSE(a.EqualsByValue(other));
  REQUIRE_FALSE(other.EqualsByValue(a));
  REQUIRE_FALSE(a.EqualsByValue(shared));
  REQUIRE_FALSE(shared.EqualsByValue(a));
  REQUIRE_FALSE(player.EqualsByValue(guestPlayer));
  REQUIRE(std::string(player.GetParentNativeScript()) == "actor");
  espm::QuestAliasDefinition def;
  def.id = 4;
  CampaignAliasObject first(1, kQuest, def), identical(1, kQuest, def),
    guest(2, kQuest, def), differentQuest(1, 0x2d512, def);
  REQUIRE(first.EqualsByValue(identical));
  REQUIRE_FALSE(first.EqualsByValue(guest));
  REQUIRE_FALSE(guest.EqualsByValue(first));
  REQUIRE_FALSE(first.EqualsByValue(differentQuest));
  REQUIRE(std::string(first.GetStringID()) != guest.GetStringID());
}

TEST_CASE(
  "Alias reflection and VMAD properties resolve the same campaign object",
  "[Quest][QuestAliases]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  AliasProperty(f);
  f.fixture->objectTable[0].variables.push_back(
    { "equal", "Bool", 0, VarValue(false) });
  f.Fragment().locals.push_back({ "lookup", "Alias" });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetAlias"), Id("self"), Id("lookup"), VarValue(1),
        VarValue(4) } },
    { FunctionCode::kOp_CompareEQ,
      { Id("equal"), Id("lookup"), Id("::Target_var") } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetID"), Id("lookup"), Id("counter"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  REQUIRE(f.Run(actor));
  REQUIRE(Counter(actor) == 4);
  const auto saved = QuestJournal::ScriptState(actor);
  REQUIRE(
    saved["scripts"][kStateKey]["values"]["boyhousefixture/equal"]["value"] ==
    true);
  REQUIRE(saved["scripts"][kStateKey]["values"]["boyhousefixture/::target_var"]
               ["value"]["kind"] == "alias");
  REQUIRE(saved["aliases"].empty()); // Reflection does not fill an alias.
  REQUIRE_FALSE(QuestJournal::Snapshot(actor).contains("vm"));
}

TEST_CASE(
  "Unique actor aliases persist host bindings and stable form references",
  "[Quest][QuestAliases]")
{
  Fixture f;
  auto& host = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  AliasProperty(f);
  const auto instance =
    "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
  host.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest));
  REQUIRE(Counter(host) == 0x1a677);
  REQUIRE(
    QuestJournal::ScriptState(host)["aliases"]["4e50d:Skyrim.esm/alias:4"] ==
    "1a677:Skyrim.esm");
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest).empty());
  REQUIRE(f.Run(guest));
  REQUIRE(Counter(guest) == 0x1a677);

  Fixture restart;
  auto& restored = restart.Add(host.GetFormId());
  restored.SetWorldInstance(instance);
  RestoreCharacter(host, restored);
  AliasProperty(restart);
  REQUIRE(restart.Run(restored, 20));
  REQUIRE(Counter(restored) == 0x1a677);
  REQUIRE(QuestJournal::ScriptState(restored)["schemaVersion"] == 6);
}

TEST_CASE("Alias binding failures roll back and unsupported optional fills "
          "stay explicit",
          "[Quest][QuestAliases]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  AliasProperty(f);
  auto& code = f.Fragment().code.instructions;
  code.insert(code.end() - 1,
              { FunctionCode::kOp_CallMethod,
                { VarValue("UnsupportedNative"), Id("self"), Id("temp"),
                  VarValue(0) } });
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_THROWS(f.Run(actor));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(QuestJournal::ScriptState(actor).empty());
  code.erase(code.end() - 2);
  REQUIRE(f.Run(actor));
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", kQuest }, { "op", "reset" } }));
  REQUIRE(QuestJournal::ScriptState(actor).empty());
  // Optional FactionFriend is a runtime-filled alias. Unknown is not None.
  f.metadata.scripts[0].properties[0].value.alias = 1;
  REQUIRE_THROWS_WITH(
    f.Run(actor),
    Catch::Matchers::ContainsSubstring("Alias fill is unresolved"));
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE("Forced reference aliases bind from owned data without using shared "
          "live objects",
          "[Quest][QuestAliases]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  AliasProperty(f, 0x4a37b, 1);
  AddOwnedScript(f, "DA08WhisperingDoorScript");
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"4e50d:Skyrim.esm\",\"4a37b:Skyrim.esm\"]",
                             false, false);
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", 0x4a37b }, { "op", "start" } }));
  REQUIRE(f.Run(actor));
  REQUIRE(Counter(actor) == 0x4a38c);
  REQUIRE(
    QuestJournal::ScriptState(actor)["aliases"]["4a37b:Skyrim.esm/alias:1"] ==
    "4a38c:Skyrim.esm");
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(0x4a38c));
}

TEST_CASE(
  "Alias reads respect stopped quests and cross-quest adapter boundaries",
  "[Quest][QuestAliases]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  AliasProperty(f, 0x4a37b, 1);
  AddOwnedScript(f, "DA08WhisperingDoorScript");
  f.Fragment().code.instructions.erase(f.Fragment().code.instructions.begin() +
                                       1);
  REQUIRE(f.Run(actor)); // A not-yet-started target quest has no filled alias.
  REQUIRE(QuestJournal::ScriptState(actor)["aliases"].empty());
  REQUIRE(
    QuestJournal::ScriptState(
      actor)["scripts"][kStateKey]["values"]["boyhousefixture/bound"]["value"]
      .is_null());
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"4e50d:Skyrim.esm\",\"4a37b:Skyrim.esm\"]",
                             false, false);
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", 0x4a37b }, { "op", "start" } }));
  actor.SetPropertyValueDump(QuestJournal::kEnabled, "[\"4e50d:Skyrim.esm\"]",
                             false, false);
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_THROWS_WITH(
    f.Run(actor, 20),
    Catch::Matchers::ContainsSubstring("adapter is not enabled"));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
}

TEST_CASE("Campaign player and base forms survive reload without exposing a "
          "guest identity",
          "[Quest][QuestAliases]")
{
  Fixture f;
  auto& host = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  BaseScripts(f);
  f.fixture->objectTable[0].variables.push_back(
    { "player", "Actor", 0, VarValue::None() });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallStatic,
      { VarValue("Game"), VarValue("GetPlayer"), Id("player"), VarValue(0) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetFormID"), Id("player"), Id("counter"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  const auto instance =
    "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
  host.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest));
  REQUIRE(Counter(host) == 0x14);
  REQUIRE(QuestJournal::ScriptState(host)["scripts"][kStateKey]["values"]
                                         ["boyhousefixture/player"]["value"] ==
          "14:Skyrim.esm");
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest).empty());
  Fixture restart;
  auto& restored = restart.Add(host.GetFormId());
  RestoreCharacter(host, restored);
  restart.fixture = f.fixture;
  BaseScripts(restart);
  restart.extraScripts = f.extraScripts;
  restart.Fragment().code.instructions.erase(
    restart.Fragment().code.instructions.begin());
  REQUIRE(restart.Run(restored, 20));
  REQUIRE(Counter(restored) == 0x14);
}

TEST_CASE(
  "Forced location aliases retain location identity in the host campaign",
  "[Quest][QuestAliases]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  AliasProperty(f, 0xe3163, 4);
  f.fixture->objectTable[0].variables[1].typeName = "LocationAlias";
  f.fixture->objectTable[0].variables[2].typeName = "Location";
  f.Fragment().code.instructions[0].args[0] = VarValue("GetLocation");
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"4e50d:Skyrim.esm\",\"e3163:Skyrim.esm\"]",
                             false, false);
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", 0xe3163 }, { "op", "start" } }));
  REQUIRE(f.Run(actor));
  REQUIRE(Counter(actor) == 0x19189);
  REQUIRE(
    QuestJournal::ScriptState(actor)["aliases"]["e3163:Skyrim.esm/alias:4"] ==
    "19189:Skyrim.esm");
}

TEST_CASE("Authored location reservations follow their running campaign",
          "[Quest][QuestAliases][LocationReservation]")
{
  Fixture f;
  auto& actor = f.Add(0xff006151);
  auto& other = f.Add(0xff006152);
  const bool helgen = GENERATE(false, true);
  // MQ101 and MQReserved both allow another claim on Helgen. C04 and
  // CR13 reserve the same Glenmoril Coven location without Allow Reserved.
  const uint32_t reader = helgen ? 0x3372b : 0xe3163;
  const uint32_t claimant = helgen ? 0x1bc95 : 0x1cef5;
  const uint32_t location = helgen ? 0x18a4a : 0x19189;
  const auto text = [&](uint32_t id) {
    return FormDesc::FromFormId(id, f.server.worldState.espmFiles).ToString();
  };
  AliasProperty(f, reader, helgen ? 63 : 4);
  f.fixture->objectTable[0].variables[1].typeName = "LocationAlias";
  f.fixture->objectTable[0].variables[2].typeName = "Location";
  f.Fragment().code.instructions[0].args[0] = VarValue("GetLocation");
  for (auto player : { &actor, &other }) {
    player->SetPropertyValueDump(QuestJournal::kEnabled,
      nlohmann::json::array({ text(kQuest), text(reader), text(claimant) }).dump(),
      false, false);
    REQUIRE(QuestJournal::Apply(*player, { { "quest", reader }, { "op", "start" } }));
  }
  REQUIRE(QuestJournal::Apply(actor, { { "quest", claimant }, { "op", "start" } }));
  QuestVmState saved(QuestJournal::ScriptState(actor), {}, {});
  saved.SetAliasBinding(text(claimant) + (helgen ? "/alias:4" : "/alias:20"),
                        text(location));
  QuestJournal::Atomic(actor, [&] { QuestJournal::SetScriptState(actor, saved.Save()); });
  REQUIRE(f.Run(other));
  REQUIRE(Counter(other) == location);
  if (!helgen) {
    const auto before = QuestJournal::Snapshot(actor);
    REQUIRE_THROWS(f.Run(actor));
    REQUIRE(QuestJournal::Snapshot(actor) == before);
    REQUIRE(QuestJournal::Apply(actor, { { "quest", claimant }, { "op", "stop" } }));
  }
  REQUIRE(f.Run(actor));
  REQUIRE(Counter(actor) == location);
}

TEST_CASE("Campaign references resolve their owned base records",
          "[Quest][QuestAliases]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  AliasProperty(f);
  f.Fragment().locals.push_back({ "base", "Form" });
  f.Fragment().code.instructions.insert(
    f.Fragment().code.instructions.begin() + 1,
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetBaseObject"), Id("bound"), Id("base"), VarValue(0) } });
  f.Fragment().code.instructions[2].args[1] = Id("base");
  REQUIRE(f.Run(actor));
  REQUIRE(Counter(actor) == 0x13bbd);
}

TEST_CASE("Alias scripts persist separate variables and owning quest identity",
          "[Quest][QuestAliases]")
{
  Fixture f;
  auto& host = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  AliasProperty(f);
  espm::QuestScriptData::Alias binding;
  binding.object.type = 1;
  binding.object.formId = kQuest;
  binding.object.alias = 4;
  binding.version = 5;
  binding.objectFormat = 2;
  binding.scripts.push_back({ "AliasFixture", 0, {} });
  f.metadata.aliases.push_back(binding);
  auto script = std::make_shared<PexScript>();
  script->source = "AliasFixture";
  Object object;
  object.NameIndex = script->source;
  object.parentClassName = "ReferenceAlias";
  object.variables.push_back({ "visits", "Int", 0, VarValue(0) });
  FunctionInfo method;
  method.valid = true;
  method.returnType = "Int";
  method.locals.push_back({ "owner", "Quest" });
  method.code.instructions = {
    { FunctionCode::kOp_IAdd, { Id("visits"), Id("visits"), VarValue(1) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetOwningQuest"), Id("self"), Id("owner"), VarValue(0) } },
    { FunctionCode::kOp_Return, { Id("visits") } }
  };
  object.states.push_back({ "", { { "Visit", method } } });
  script->objectTable.push_back(object);
  f.extraScripts.push_back(script);
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("Visit"), Id("::Target_var"), Id("counter"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  const auto instance =
    "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
  host.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest));
  REQUIRE(f.Run(guest, 20));
  REQUIRE(Counter(host) == 2);
  const auto saved = QuestJournal::ScriptState(host);
  REQUIRE(saved["scripts"]["4e50d:Skyrim.esm/alias:4/aliasfixture"]["values"]
               ["aliasfixture/visits"]["value"] == 2);
  REQUIRE(saved["aliases"].empty()); // The script did not request a target.
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest).empty());
  REQUIRE(f.Run(guest));
  REQUIRE(Counter(guest) == 1);
}

TEST_CASE("Invalid saved aliases and dynamic form lookups cannot cross the "
          "campaign boundary",
          "[Quest][QuestAliases]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  AliasProperty(f);
  REQUIRE(f.Run(actor));
  auto ledger = nlohmann::json::parse(
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty));
  ledger["vm"]["scripts"][kStateKey]["values"]["boyhousefixture/::target_var"]
        ["value"]["id"] = -1;
  actor.SetPropertyValueDump(QuestJournal::kProperty, ledger.dump(), false,
                             false);
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_THROWS_WITH(f.Run(actor, 20),
                      Catch::Matchers::ContainsSubstring(
                        "Invalid saved campaign alias identity"));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", kQuest }, { "op", "reset" } }));
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallStatic,
      { VarValue("Game"), VarValue("GetForm"), Id("bound"), VarValue(1),
        VarValue(static_cast<int32_t>(0xff000002)) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  REQUIRE_THROWS_WITH(
    f.Run(actor),
    Catch::Matchers::ContainsSubstring("campaign reference allocation"));
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE("Invalid saved targets cannot empty or retype required aliases",
          "[Quest][QuestAliases]")
{
  for (const auto& target :
       { nlohmann::json(nullptr), nlohmann::json("13bbd:Skyrim.esm") }) {
    Fixture f;
    auto& actor = f.Add(0xff000001);
    AliasProperty(f);
    REQUIRE(f.Run(actor));
    auto ledger = nlohmann::json::parse(
      actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty));
    ledger["vm"]["aliases"]["4e50d:Skyrim.esm/alias:4"] = target;
    actor.SetPropertyValueDump(QuestJournal::kProperty, ledger.dump(), false,
                               false);
    const auto before =
      actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
    REQUIRE_THROWS_WITH(f.Run(actor, 20),
                        Catch::Matchers::ContainsSubstring(
                          target.is_null()
                            ? "Required alias has an empty saved binding"
                            : "Alias target type mismatch"));
    REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            before);
  }
}

TEST_CASE("Scene and dialogue ownership resolves the host campaign quest",
          "[Quest][QuestRecordOwners]")
{
  for (const auto& [id, type] : std::vector<std::pair<uint32_t, std::string>>{
         { 0xd50f3, "Scene" }, { 0x98d4a, "TopicInfo" } }) {
    Fixture f;
    auto& host = f.Add(0xff000001);
    auto& guest = f.Add(0xff000002);
    BaseScripts(f);
    espm::QuestScriptValue value;
    value.type = 1;
    value.formId = id;
    value.alias = 0xffff;
    f.metadata.scripts[0].properties.push_back({ "Record", 1, value });
    f.fixture->objectTable[0].variables.push_back(
      { "::Record_var", type, 0, VarValue::None() });
    f.fixture->objectTable[0].variables.push_back(
      { "owner", "Quest", 0, VarValue::None() });
    f.Fragment().code.instructions = {
      { FunctionCode::kOp_CallMethod,
        { VarValue("GetOwningQuest"), Id("::Record_var"), Id("owner"),
          VarValue(0) } },
      { FunctionCode::kOp_CallMethod,
        { VarValue("GetFormID"), Id("owner"), Id("counter"), VarValue(0) } },
      { FunctionCode::kOp_CallMethod,
        { VarValue("SetObjectiveDisplayed"), Id("owner"), Id("temp"),
          VarValue(2), VarValue(10), VarValue(true) } },
      { FunctionCode::kOp_Return, { VarValue::None() } }
    };
    const auto instance =
      "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
    host.SetWorldInstance(instance);
    guest.SetWorldInstance(instance);
    REQUIRE(f.Run(guest));
    REQUIRE(Counter(host) == kQuest);
    REQUIRE(QuestJournal::Get(host, kQuest)["objectives"]["10"]["displayed"] ==
            true);
    REQUIRE(QuestJournal::ScriptState(
              host)["scripts"][kStateKey]["values"]["boyhousefixture/owner"]
                   ["value"] == "4e50d:Skyrim.esm");
    // The scene has several package-action PNAMs before its parent quest.
    // The INFO's owning quest comes from its winning DIAL, not its own fields.
    guest.SetWorldInstance("");
    REQUIRE(QuestJournal::Get(guest, kQuest)["objectives"].empty());
    REQUIRE(QuestJournal::ScriptState(guest).empty());
    REQUIRE(f.Run(guest));
    REQUIRE(Counter(guest) == kQuest);
    auto& code = f.Fragment().code.instructions;
    code.insert(code.end() - 1,
                { FunctionCode::kOp_CallMethod,
                  { VarValue("UnsupportedNative"), Id("owner"), Id("temp"),
                    VarValue(0) } });
    const auto before =
      guest.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
    REQUIRE_THROWS(f.Run(guest, 20));
    REQUIRE(guest.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            before);
  }
}

namespace {
constexpr uint32_t kConditionalQuest =
  0x3372b; // MQ101's original log branches.
const char* kConditionalState = "3372b:Skyrim.esm/boyhousefixture";
void ConditionalFixture(Fixture& f, int path)
{
  // Use a nonstandard bit index: names in the PEX table define user flags.
  f.fixture->userFlagTable.push_back({ "Conditional", 4 });
  auto& object = f.fixture->objectTable[0];
  object.userFlags = 16;
  object.variables.push_back({ "::FactionPath_var", "Int", 16, VarValue(0) });
  auto setter = f.Fragment(), one = setter, two = setter;
  setter.code.instructions = {
    { FunctionCode::kOp_Assign, { Id("::FactionPath_var"), VarValue(path) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  one.code.instructions = {
    { FunctionCode::kOp_Assign, { Id("counter"), VarValue(11) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  two.code.instructions = {
    { FunctionCode::kOp_Assign, { Id("counter"), VarValue(22) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  object.states[0].functions = { { "Setter", setter },
                                 { "One", one },
                                 { "Two", two } };
  f.metadata.fragments = { { 250, 0, 1, "BoyhouseFixture", "Setter" },
                           { 250, 1, 1, "BoyhouseFixture", "One" },
                           { 250, 2, 1, "BoyhouseFixture", "Two" },
                           { 255, 1, 1, "BoyhouseFixture", "One" },
                           { 255, 2, 1, "BoyhouseFixture", "Two" } };
}
void EnableConditional(MpActor& actor)
{
  actor.SetPropertyValueDump(QuestJournal::kEnabled, "[\"3372b:Skyrim.esm\"]",
                             false, false);
}
int ConditionalCounter(MpActor& actor)
{
  return QuestJournal::ScriptState(
           actor)["scripts"][kConditionalState]["values"]
                 ["boyhousefixture/counter"]["value"]
                   .get<int>();
}
}

TEST_CASE("Owned conditional branches see earlier fragment writes in the host",
          "[Quest][QuestVM][QuestVariableConditions]")
{
  const auto path = GENERATE(1, 2);
  Fixture f;
  ConditionalFixture(f, path);
  auto& host = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  EnableConditional(host);
  EnableConditional(guest);
  // Give the guest a different personal branch before joining the host.
  auto& setter = f.fixture->objectTable[0].states[0].functions[0].function;
  setter.code.instructions[0].args[1] = VarValue(3 - path);
  REQUIRE(f.Run(guest, 250, kConditionalQuest));
  const auto personal = QuestJournal::ScriptState(guest);
  setter.code.instructions[0].args[1] = VarValue(path);
  const auto instance =
    "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
  host.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest, 250, kConditionalQuest));
  REQUIRE(ConditionalCounter(host) == path * 11);
  REQUIRE(ConditionalCounter(guest) == path * 11);
  REQUIRE_FALSE(QuestJournal::Snapshot(guest).contains("vm"));
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest) == personal);
  REQUIRE(f.Run(guest, 255, kConditionalQuest));
  REQUIRE(ConditionalCounter(guest) == (3 - path) * 11);
  REQUIRE(ConditionalCounter(host) == path * 11);
}

TEST_CASE("Quest variable conditions survive character reload and inheritance",
          "[Quest][QuestVM][QuestVariableConditions]")
{
  Fixture f;
  ConditionalFixture(f, 2);
  SECTION("declared on the attached script")
  {
  }
  SECTION("declared on a conditional parent")
  {
    auto parent = std::make_shared<PexScript>();
    parent->source = "ConditionalParent";
    parent->userFlagTable = f.fixture->userFlagTable;
    Object object;
    object.NameIndex = parent->source;
    object.parentClassName = "Quest";
    object.userFlags = 16;
    object.variables.push_back(f.fixture->objectTable[0].variables.back());
    object.states.push_back({ "", { { "SetPath", f.Fragment() } } });
    parent->objectTable.push_back(object);
    f.fixture->objectTable[0].variables.pop_back();
    f.fixture->objectTable[0].parentClassName = parent->source;
    // A compiled child calls a parent method/property; it cannot directly
    // address a parent's private backing variable in its own frame.
    f.Fragment().code.instructions = {
      { FunctionCode::kOp_CallParent,
        { VarValue("SetPath"), Id("temp"), VarValue(0) } },
      { FunctionCode::kOp_Return, { VarValue::None() } }
    };
    f.extraScripts.push_back(parent);
  }
  auto& actor = f.Add(0xff000001);
  EnableConditional(actor);
  REQUIRE(f.Run(actor, 250, kConditionalQuest));
  Fixture restarted;
  restarted.fixture = f.fixture;
  restarted.metadata = f.metadata;
  restarted.extraScripts = f.extraScripts;
  auto& restored = restarted.Add(actor.GetFormId());
  const auto dump = MpChangeForm::ToJson(actor.GetChangeForm()).dump();
  simdjson::dom::parser parser;
  auto parsed = parser.parse(dump).value();
  restored.ApplyChangeForm(MpChangeForm::JsonToChangeForm(parsed));
  REQUIRE(restarted.Run(restored, 255, kConditionalQuest));
  REQUIRE(ConditionalCounter(restored) == 22);
}

TEST_CASE("Conditional reads use numeric types and case insensitive names",
          "[Quest][QuestVM][QuestVariableConditions]")
{
  Fixture f;
  ConditionalFixture(f, 1);
  // No setter at stage 255: read the PEX default directly.
  auto& variable = f.fixture->objectTable[0].variables.back();
  variable.name = "::factionpath_VAR";
  SECTION("float")
  {
    variable.typeName = "Float";
    variable.value = VarValue(1.0);
  }
  SECTION("boolean")
  {
    variable.typeName = "Bool";
    variable.value = VarValue(true);
  }
  SECTION("integer")
  {
    variable.value = VarValue(1);
  }
  auto& actor = f.Add(0xff000001);
  EnableConditional(actor);
  REQUIRE(f.Run(actor, 255, kConditionalQuest));
  REQUIRE(ConditionalCounter(actor) == 11);
}

TEST_CASE("Invalid conditional variables roll back preceding fragments",
          "[Quest][QuestVM][QuestVariableConditions]")
{
  Fixture f;
  ConditionalFixture(f, 1);
  auto& object = f.fixture->objectTable[0];
  SECTION("script is not conditional")
  {
    object.userFlags = 0;
  }
  SECTION("variable is not conditional")
  {
    object.variables.back().userFlags = 0;
  }
  SECTION("variable declaration is nonnumeric")
  {
    object.variables.back().typeName = "String";
  }
  SECTION("variable does not exist")
  {
    object.variables.back().name = "DifferentVariable";
    f.Fragment().code.instructions[0].args[0] = Id("counter");
  }
  SECTION("ambiguous conditional scripts")
  {
    auto other = std::make_shared<PexScript>();
    other->source = "OtherConditional";
    other->userFlagTable = f.fixture->userFlagTable;
    other->objectTable.push_back(object);
    other->objectTable[0].NameIndex = other->source;
    f.extraScripts.push_back(other);
    f.metadata.scripts.push_back({ other->source, 0, {} });
  }
  auto& actor = f.Add(0xff000001);
  EnableConditional(actor);
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_THROWS(f.Run(actor, 250, kConditionalQuest));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE("Owned civil war conditions compare private variables and globals",
          "[Quest][QuestVM][QuestVariableConditions]")
{
  Fixture f;
  ConditionalFixture(f, 1);
  constexpr uint32_t objective = 0x29940, civilWar = 0x19e53;
  for (const auto* script :
       { "CWHoldManagerScript", "QF_CW_00019E53", "CWScript" })
    AddOwnedScript(f, script);
  // CWObj stage 1 has two original GetVMQuestVariable/UseGlobal branches.
  f.metadata.fragments = { { 1, 0, 1, "BoyhouseFixture", "One" },
                           { 1, 1, 1, "BoyhouseFixture", "Two" } };
  auto& actor = f.Add(0xff000001);
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"29940:Skyrim.esm\",\"19e53:Skyrim.esm\"]",
                             false, false);
  REQUIRE(
    QuestJournal::Apply(actor, { { "quest", civilWar }, { "op", "start" } }));
  QuestJournal::Atomic(actor, [&] {
    QuestVmState vm(nlohmann::json::object(), {}, {});
    vm.SetScript("19e53:Skyrim.esm/cwscript",
                 { { "schemaVersion", 1 },
                   { "values",
                     { { "cwscript/::playerallegiance_var",
                         { { "type", 3 }, { "value", 9 } } } } } });
    // Distinct from the masters' defaults. Only the first comparison matches.
    vm.SetGlobal("73f10:Skyrim.esm", 9);
    vm.SetGlobal("73f11:Skyrim.esm", 10);
    QuestJournal::SetScriptState(actor, vm.Save());
  });
  const auto before =
    actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  SECTION("reads the current campaign")
  {
    REQUIRE(f.Run(actor, 1, objective));
    REQUIRE(QuestJournal::ScriptState(
              actor)["scripts"]["29940:Skyrim.esm/boyhousefixture"]["values"]
                    ["boyhousefixture/counter"]["value"] == 11);
  }
  SECTION("later logs see earlier uncommitted comparison-global writes")
  {
    espm::QuestScriptValue global;
    global.type = 1;
    global.alias = 0xffff;
    global.formId = 0x73f11;
    f.metadata.scripts[0].properties.push_back({ "Comparison", 1, global });
    f.fixture->objectTable[0].variables.push_back(
      { "::Comparison_var", "GlobalVariable", 0, VarValue::None() });
    auto& one = f.fixture->objectTable[0].states[0].functions[1].function;
    one.code.instructions.insert(
      one.code.instructions.begin(),
      { FunctionCode::kOp_CallMethod,
        { VarValue("SetValue"), Id("::Comparison_var"), Id("temp"),
          VarValue(1), VarValue(9.0) } });
    SECTION("both matching logs commit")
    {
      REQUIRE(f.Run(actor, 1, objective));
      const auto saved = QuestJournal::ScriptState(actor);
      REQUIRE(saved["globals"]["73f11:Skyrim.esm"] == 9.0);
      REQUIRE(saved["scripts"]["29940:Skyrim.esm/boyhousefixture"]["values"]
                   ["boyhousefixture/counter"]["value"] == 22);
    }
    SECTION("later failure rolls back globals and earlier fragment effects")
    {
      auto& two = f.fixture->objectTable[0].states[0].functions[2].function;
      two.code.instructions.insert(
        two.code.instructions.begin(),
        { FunctionCode::kOp_CallStatic,
          { VarValue("Utility"), VarValue("Wait"), Id("temp"), VarValue(1),
            VarValue(1.0) } });
      REQUIRE_THROWS(f.Run(actor, 1, objective));
      REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
              before);
    }
  }
  SECTION("cross quest adapter is required")
  {
    actor.SetPropertyValueDump(QuestJournal::kEnabled,
                               "[\"29940:Skyrim.esm\"]", false, false);
    REQUIRE_THROWS(f.Run(actor, 1, objective));
    REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            before);
  }
  SECTION(
    "stopped script state is not treated as an initialized running quest")
  {
    REQUIRE(
      QuestJournal::Apply(actor, { { "quest", civilWar }, { "op", "stop" } }));
    const auto stopped =
      actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
    REQUIRE_THROWS_WITH(
      f.Run(actor, 1, objective),
      Catch::Matchers::ContainsSubstring("requires a running quest"));
    REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            stopped);
  }
}

namespace {
constexpr uint32_t kScriptedReference = 0x6debb;
const char* kReferenceState =
  "reference:6debb:Skyrim.esm/defaultsetstagetrigscript";
void ReferenceFixture(Fixture& f)
{
  BaseScripts(f);
  espm::QuestScriptValue target;
  target.type = 1;
  target.formId = kScriptedReference;
  target.alias = 0xffff;
  f.metadata.scripts[0].properties.push_back({ "Target", 1, target });
  f.fixture->objectTable[0].variables.push_back(
    { "::Target_var", "ObjectReference", 0, VarValue::None() });
  f.fixture->objectTable[0].variables.push_back(
    { "scripted", "defaultSetStageTRIGScript", 0, VarValue::None() });
  auto script = std::make_shared<PexScript>();
  script->source = "defaultSetStageTRIGScript";
  Object object;
  object.NameIndex = script->source;
  object.parentClassName = "ObjectReference";
  object.variables = { { "counter", "Int", 0, VarValue(0) },
                       { "::stage_var", "Int", 0, VarValue::None() } };
  FunctionInfo step;
  step.valid = true;
  step.returnType = "Int";
  step.code.instructions = { { FunctionCode::kOp_IAdd,
                               { Id("counter"), Id("counter"),
                                 Id("::stage_var") } },
                             { FunctionCode::kOp_Return, { Id("counter") } } };
  object.states.push_back({ "", { { "Step", step } } });
  script->objectTable.push_back(object);
  f.extraScripts.push_back(script);
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_Cast, { Id("scripted"), Id("::Target_var") } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("Step"), Id("scripted"), Id("counter"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
}
int SavedReferenceCounter(MpActor& actor)
{
  return QuestJournal::ScriptState(
           actor)["scripts"][kReferenceState]["values"]
                 ["defaultsetstagetrigscript/counter"]["value"]
                   .get<int>();
}
}

TEST_CASE("Reference bindings merge owned base and placed properties once",
          "[Quest][ReferenceScripts]")
{
  Fixture f;
  const auto bindings = CampaignReferenceScripts::Read(
    f.server.worldState,
    GetEspmLoader().GetBrowser().LookupById(kScriptedReference));
  REQUIRE(bindings.size() == 1);
  const auto& props = bindings[0].properties;
  const auto quest =
    std::find_if(props.begin(), props.end(),
                 [](const auto& prop) { return prop.name == "myQuest"; });
  REQUIRE(quest != props.end());
  REQUIRE(quest->value.formId == 0x36191);
  const auto stage =
    std::find_if(props.begin(), props.end(),
                 [](const auto& prop) { return prop.name == "stage"; });
  REQUIRE(stage != props.end());
  REQUIRE(stage->value.integer == 170);
}

TEST_CASE("NPC reference scripts follow deterministic template inheritance",
          "[Quest][ReferenceScripts]")
{
  Fixture f;
  const auto& browser = GetEspmLoader().GetBrowser();
  // The placed NPC inherits UseScript through 3763a -> 8a1c9.
  const auto bindings = CampaignReferenceScripts::Read(
    f.server.worldState, browser.LookupById(0x8767a));
  REQUIRE(bindings.size() == 1);
  auto name = bindings[0].name;
  for (auto& c : name)
    if (c >= 'A' && c <= 'Z')
      c += 'a' - 'A';
  REQUIRE(name == "masterambushscript");
  // This chain reaches LVLN. Selecting a random NPC would break replay.
  REQUIRE_THROWS_WITH(CampaignReferenceScripts::Read(
                        f.server.worldState, browser.LookupById(0x29d87)),
                      Catch::Matchers::ContainsSubstring(
                        "campaign leveled actor template selection"));
}

TEST_CASE(
  "Reference script variables follow the campaign and survive quest reset",
  "[Quest][QuestVM][ReferenceScripts]")
{
  Fixture f;
  ReferenceFixture(f);
  auto& host = f.Add(0xff000001);
  auto& guest = f.Add(0xff000002);
  REQUIRE(f.Run(guest));
  REQUIRE(SavedReferenceCounter(guest) == 170);
  const auto personal = QuestJournal::ScriptState(guest);
  const auto instance =
    "campaign:" + std::to_string(host.GetFormId()) + ":fixture";
  host.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest));
  REQUIRE(f.Run(guest, 20));
  REQUIRE(SavedReferenceCounter(host) == 340);
  REQUIRE(
    QuestJournal::Apply(guest, { { "quest", kQuest }, { "op", "reset" } }));
  REQUIRE(SavedReferenceCounter(host) == 340);
  REQUIRE(f.Run(guest));
  REQUIRE(SavedReferenceCounter(host) == 510);
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest) == personal);
  REQUIRE(f.Run(guest, 20));
  REQUIRE(SavedReferenceCounter(guest) == 340);
  REQUIRE(SavedReferenceCounter(host) == 510);
}

TEST_CASE(
  "Reference script roots reload and later failure rolls back their writes",
  "[Quest][QuestVM][ReferenceScripts]")
{
  Fixture f;
  ReferenceFixture(f);
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  Fixture restarted;
  ReferenceFixture(restarted);
  auto& restored = restarted.Add(actor.GetFormId());
  const auto dump = MpChangeForm::ToJson(actor.GetChangeForm()).dump();
  simdjson::dom::parser parser;
  auto parsed = parser.parse(dump).value();
  restored.ApplyChangeForm(MpChangeForm::JsonToChangeForm(parsed));
  SECTION("reload preserves state")
  {
    REQUIRE(restarted.Run(restored, 20));
    REQUIRE(SavedReferenceCounter(restored) == 340);
  }
  SECTION("later failure rolls back")
  {
    const auto before =
      restored.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
    auto& code = restarted.Fragment().code.instructions;
    code.insert(code.end() - 1,
                { FunctionCode::kOp_CallStatic,
                  { VarValue("Utility"), VarValue("Wait"), Id("temp"),
                    VarValue(1), VarValue(1.0) } });
    REQUIRE_THROWS(restarted.Run(restored, 20));
    REQUIRE(restored.GetDynamicFields().GetValueDump(
              QuestJournal::kProperty) == before);
  }
}

TEST_CASE(
  "Different quests share one campaign reference script instance state",
  "[Quest][QuestVM][ReferenceScripts]")
{
  Fixture f;
  ReferenceFixture(f);
  f.metadata.fragments.push_back({ 5, 0, 1, "BoyhouseFixture", "Fragment" });
  auto& actor = f.Add(0xff000001);
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"4e50d:Skyrim.esm\",\"2d512:Skyrim.esm\"]",
                             false, false);
  REQUIRE(f.Run(actor));
  REQUIRE(SavedReferenceCounter(actor) == 170);
  REQUIRE(f.Run(actor, 5, 0x2d512));
  REQUIRE(SavedReferenceCounter(actor) == 340);
  const auto state = QuestJournal::ScriptState(actor);
  REQUIRE(state["scripts"][kStateKey]["values"]["boyhousefixture/counter"]
               ["value"] == 170);
  REQUIRE(state["scripts"]["2d512:Skyrim.esm/boyhousefixture"]["values"]
               ["boyhousefixture/counter"]["value"] == 340);
}

TEST_CASE(
  "Unavailable reference code and removed quest attachments cannot execute",
  "[Quest][QuestVM][ReferenceScripts]")
{
  Fixture f;
  auto& actor = f.Add(0xff000001);
  SECTION("missing reference script fails explicitly")
  {
    ReferenceFixture(f);
    f.extraScripts.pop_back();
    REQUIRE_THROWS_WITH(
      f.Run(actor),
      Catch::Matchers::ContainsSubstring("Missing campaign reference script"));
  }
  SECTION("removed local quest script")
  {
    f.metadata.scripts[0].status = 2;
    REQUIRE_THROWS(f.Run(actor));
  }
  SECTION("removed inherited quest script")
  {
    f.metadata.scripts[0].status = 3;
    REQUIRE_THROWS(f.Run(actor));
  }
  REQUIRE(QuestJournal::Get(actor, kQuest)["stages"].empty());
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

namespace {
FunctionInfo Returns(int value)
{
  FunctionInfo fn;
  fn.valid = true;
  fn.returnType = "Int";
  fn.code.instructions = { { FunctionCode::kOp_Return, { VarValue(value) } } };
  return fn;
}
std::shared_ptr<PexScript> MethodScript(Fixture& f, const char* name,
                                        const char* parent, bool attach)
{
  auto pex = std::make_shared<PexScript>();
  pex->source = name;
  Object object;
  object.NameIndex = name;
  object.parentClassName = parent;
  object.states.push_back({ "", {} });
  pex->objectTable.push_back(object);
  f.extraScripts.push_back(pex);
  if (attach)
    f.metadata.scripts.insert(f.metadata.scripts.begin(), { name, 0, {} });
  return pex;
}
int MethodResult(MpActor& actor)
{
  return QuestJournal::ScriptState(actor)["scripts"][kStateKey]["values"]
                                         ["boyhousefixture/counter"]["value"]
                                           .get<int>();
}
void CallFixture(Fixture& f, const char* name, const char* receiver = "self")
{
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue(name), Id(receiver), Id("counter"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
}
}

TEST_CASE("Campaign method calls select the receiver script instead of the "
          "first attachment",
          "[Quest][QuestVM][MethodDispatch]")
{
  Fixture f;
  auto sibling = MethodScript(f, "OtherBinding", "Quest", true);
  sibling->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(99) });
  f.fixture->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(7) });
  SECTION("self remains in its own binding")
  {
    CallFixture(f, "Read");
  }
  SECTION("typed reference selects its binding case insensitively")
  {
    espm::QuestScriptValue target;
    target.type = 1;
    target.formId = kQuest;
    target.alias = 0xffff;
    f.metadata.scripts.back().properties.push_back({ "Target", 1, target });
    f.fixture->objectTable[0].variables.push_back(
      { "::Target_var", "BOYHOUSEFIXTURE", 0, VarValue::None() });
    CallFixture(f, "rEAd", "::Target_var");
  }
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  REQUIRE(MethodResult(actor) == 7);
}

TEST_CASE("Campaign inherited methods preserve virtual self and explicit "
          "parent dispatch",
          "[Quest][QuestVM][MethodDispatch]")
{
  Fixture f;
  auto sibling = MethodScript(f, "OtherBinding", "Quest", true);
  sibling->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(99) });
  auto parent = MethodScript(f, "MethodParent", "Quest", false);
  parent->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(13) });
  f.fixture->objectTable[0].parentClassName = "MethodParent";
  f.fixture->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(7) });
  int expected = 0;
  SECTION("inherited body calls the child's override through self")
  {
    FunctionInfo indirect = Returns(0);
    indirect.locals.push_back({ "result", "Int" });
    indirect.code.instructions = {
      { FunctionCode::kOp_CallMethod,
        { VarValue("Read"), Id("self"), Id("result"), VarValue(0) } },
      { FunctionCode::kOp_Return, { Id("result") } }
    };
    parent->objectTable[0].states[0].functions.push_back(
      { "Indirect", indirect });
    CallFixture(f, "Indirect");
    expected = 7;
  }
  SECTION("parent bypasses the child and unrelated attachments")
  {
    f.Fragment().code.instructions = {
      { FunctionCode::kOp_CallParent,
        { VarValue("Read"), Id("counter"), VarValue(0) } },
      { FunctionCode::kOp_Return, { VarValue::None() } }
    };
    expected = 13;
  }
  SECTION("a cast to an unattached ancestor still dispatches virtually")
  {
    f.fixture->objectTable[0].variables.push_back(
      { "parentRef", "MethodParent", 0, VarValue::None() });
    CallFixture(f, "Read", "parentRef");
    f.Fragment().code.instructions.insert(
      f.Fragment().code.instructions.begin(),
      { FunctionCode::kOp_Cast, { Id("parentRef"), Id("self") } });
    expected = 7;
  }
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  REQUIRE(MethodResult(actor) == expected);
}

TEST_CASE("Campaign native declarations execute registered implementations or "
          "roll back",
          "[Quest][QuestVM][MethodDispatch]")
{
  Fixture f;
  FunctionInfo native = Returns(99);
  native.flags = 2;
  f.quest->objectTable[0].states.push_back({ "", { { "GetStage", native } } });
  auto& actor = f.Add(0xff000001);
  SECTION("registered inherited native returns real journal state")
  {
    CallFixture(f, "GetStage");
    REQUIRE(f.Run(actor));
    REQUIRE(MethodResult(actor) == 10);
  }
  SECTION("shared engine helpers use the registered implementation once")
  {
    MethodScript(f, "OtherBinding", "Quest", true);
    f.quest->objectTable[0].states[0].functions[0].function.flags = 0;
    espm::QuestScriptValue target;
    target.type = 1;
    target.formId = kQuest;
    target.alias = 0xffff;
    f.metadata.scripts.back().properties.push_back({ "Target", 1, target });
    f.fixture->objectTable[0].variables.push_back(
      { "::Target_var", "Quest", 0, VarValue::None() });
    CallFixture(f, "GetStage", "::Target_var");
    REQUIRE(f.Run(actor));
    REQUIRE(MethodResult(actor) == 10);
  }
  SECTION("missing native cannot execute an empty or forged body")
  {
    f.fixture->objectTable[0].states[0].functions.push_back(
      { "Missing", native });
    auto& code = f.Fragment().code.instructions;
    code.insert(
      code.end() - 1,
      { FunctionCode::kOp_CallMethod,
        { VarValue("Missing"), Id("self"), Id("temp"), VarValue(0) } });
    const auto before = QuestJournal::Snapshot(actor);
    REQUIRE_THROWS_WITH(
      f.Run(actor),
      Catch::Matchers::ContainsSubstring("Unimplemented native"));
    REQUIRE(QuestJournal::Snapshot(actor) == before);
    REQUIRE(QuestJournal::ScriptState(actor).empty());
  }
  SECTION("custom native declaration cannot fall through to the engine base")
  {
    f.fixture->objectTable[0].states[0].functions.push_back(
      { "GetStage", native });
    CallFixture(f, "GetStage");
    REQUIRE_THROWS_WITH(f.Run(actor),
                        Catch::Matchers::ContainsSubstring(
                          "Unimplemented native: BoyhouseFixture.GetStage"));
    REQUIRE(QuestJournal::Get(actor, kQuest)["stages"].empty());
  }
  SECTION("native method arguments must match its declaration")
  {
    native.params.push_back({ "unexpected", "Int" });
    f.quest->objectTable[0].states[0].functions[0].function = native;
    CallFixture(f, "GetStage");
    REQUIRE_THROWS_WITH(
      f.Run(actor),
      Catch::Matchers::ContainsSubstring("argument count mismatch"));
    REQUIRE(QuestJournal::ScriptState(actor).empty());
  }
}

TEST_CASE("Ambiguous or invalid campaign method targets never choose an "
          "unrelated script",
          "[Quest][QuestVM][MethodDispatch]")
{
  Fixture f;
  auto sibling = MethodScript(f, "OtherBinding", "Quest", true);
  sibling->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(99) });
  f.fixture->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(7) });
  espm::QuestScriptValue target;
  target.type = 1;
  target.formId = kQuest;
  target.alias = 0xffff;
  f.metadata.scripts.back().properties.push_back({ "Target", 1, target });
  f.fixture->objectTable[0].variables.push_back(
    { "::Target_var", "Quest", 0, VarValue::None() });
  CallFixture(f, "Read", "::Target_var");
  std::string error = "Ambiguous Papyrus method binding";
  SECTION("two unqualified implementations")
  {
  }
  SECTION("unattached custom receiver")
  {
    f.fixture->objectTable[0].variables.back().typeName = "MissingBinding";
    error = "receiver has no matching script binding";
  }
  SECTION("None remains None")
  {
    f.metadata.scripts.back().properties[0].value.formId = 0;
    error = "Method called on None";
  }
  SECTION("a malformed nonobject target cannot become a pointer")
  {
    f.metadata.scripts.back().properties[0].value.type = 3;
    f.metadata.scripts.back().properties[0].value.integer = 1;
    error = "method target is not an object";
  }
  SECTION("malformed state cannot become a string pointer")
  {
    CallFixture(f, "Read");
    f.Fragment().code.instructions.insert(
      f.Fragment().code.instructions.begin(),
      { FunctionCode::kOp_Assign, { Id("::State"), VarValue(1) } });
    error = "Invalid Papyrus instance state";
  }
  SECTION("global function cannot be invoked as a method")
  {
    f.fixture->objectTable[0].variables.back().typeName = "BoyhouseFixture";
    f.fixture->objectTable[0].states[0].functions.back().function.flags = 1;
    error = "Global Papyrus function called as a method";
  }
  auto& actor = f.Add(0xff000001);
  REQUIRE_THROWS_WITH(f.Run(actor), Catch::Matchers::ContainsSubstring(error));
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE("Campaign method state and state events are scoped to the receiver",
          "[Quest][QuestVM][MethodDispatch]")
{
  Fixture f;
  f.fixture->objectTable[0].autoStateName = "BUSY";
  f.fixture->objectTable[0].states[0].functions.push_back(
    { "Read", Returns(1) });
  auto stateEvent = Returns(0);
  stateEvent.returnType = "None";
  stateEvent.code.instructions = {
    { FunctionCode::kOp_Assign, { Id("counter"), VarValue(9) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  f.fixture->objectTable[0].states.push_back(
    { "Busy", { { "Read", Returns(8) }, { "OnBeginState", stateEvent } } });
  auto sibling = MethodScript(f, "OtherBinding", "Quest", true);
  sibling->objectTable[0].variables.push_back(
    { "counter", "Int", 0, VarValue(0) });
  stateEvent.code.instructions[0].args[1] = VarValue(99);
  sibling->objectTable[0].states[0].functions.push_back(
    { "OnBeginState", stateEvent });
  int expected = 0;
  bool changedSibling = false;
  SECTION("state names and methods ignore case")
  {
    CallFixture(f, "rEAd");
    expected = 8;
  }
  SECTION("explicit state event targets self only")
  {
    CallFixture(f, "ONBEGINSTATE");
    f.Fragment().code.instructions[0].args[2] = Id("temp");
    expected = 9;
  }
  SECTION("state event targets another receiver")
  {
    espm::QuestScriptValue target;
    target.type = 1;
    target.formId = kQuest;
    target.alias = 0xffff;
    f.metadata.scripts.back().properties.push_back({ "Target", 1, target });
    f.fixture->objectTable[0].variables.push_back(
      { "::Target_var", "OtherBinding", 0, VarValue::None() });
    CallFixture(f, "OnBeginState", "::Target_var");
    f.Fragment().code.instructions[0].args[2] = Id("temp");
    changedSibling = true;
  }
  SECTION("inherited implementations use the derived instance state")
  {
    auto parent = MethodScript(f, "MethodParent", "Quest", false);
    f.fixture->objectTable[0].parentClassName = "MethodParent";
    parent->objectTable[0].states[0].functions.push_back(
      { "ReadParent", Returns(20) });
    parent->objectTable[0].states.push_back(
      { "Busy", { { "ReadParent", Returns(21) } } });
    CallFixture(f, "ReadParent");
    expected = 21;
  }
  SECTION("parent state writes update the same derived instance")
  {
    auto parent = MethodScript(f, "MethodParent", "Quest", false);
    f.fixture->objectTable[0].parentClassName = "MethodParent";
    f.fixture->objectTable[0].states.push_back(
      { "Idle", { { "Read", Returns(16) } } });
    FunctionInfo change = Returns(0);
    change.code.instructions.insert(
      change.code.instructions.begin(),
      { FunctionCode::kOp_Assign, { Id("::State"), VarValue("idle") } });
    parent->objectTable[0].states[0].functions.push_back({ "Change", change });
    CallFixture(f, "Read");
    f.Fragment().code.instructions.insert(
      f.Fragment().code.instructions.begin(),
      { FunctionCode::kOp_CallParent,
        { VarValue("Change"), Id("temp"), VarValue(0) } });
    expected = 16;
  }
  f.Fragment().code.instructions.insert(
    f.Fragment().code.instructions.end() - 1,
    { FunctionCode::kOp_IAdd, { Id("counter"), Id("counter"), VarValue(0) } });
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  REQUIRE(MethodResult(actor) == expected);
  const auto state = QuestJournal::ScriptState(actor);
  const auto& values =
    state["scripts"]["4e50d:Skyrim.esm/otherbinding"]["values"];
  if (changedSibling)
    REQUIRE(values["otherbinding/counter"]["value"] == 99);
  else
    REQUIRE_FALSE(values.contains("otherbinding/counter"));
}

TEST_CASE(
  "Invalid campaign inheritance and ambiguous casts fail before commit",
  "[Quest][QuestVM][MethodDispatch]")
{
  Fixture f;
  auto parent = MethodScript(f, "MethodParent", "Quest", false);
  f.fixture->objectTable[0].parentClassName = "MethodParent";
  std::string error;
  SECTION("cyclic inheritance cannot overflow the server stack")
  {
    parent->objectTable[0].parentClassName = "BoyhouseFixture";
    error = "inheritance cycle/depth exceeded";
  }
  SECTION("missing parent cannot be silently dropped")
  {
    parent->objectTable[0].parentClassName = "MissingParent";
    error = "Unable to find parent script";
  }
  SECTION("an ambiguous custom ancestor requires an explicit binding")
  {
    MethodScript(f, "OtherBinding", "MethodParent", true);
    f.fixture->objectTable[0].variables.push_back(
      { "parentRef", "MethodParent", 0, VarValue::None() });
    f.Fragment().code.instructions.insert(
      f.Fragment().code.instructions.begin(),
      { FunctionCode::kOp_Cast, { Id("parentRef"), Id("self") } });
    error = "Ambiguous Papyrus script cast";
  }
  auto& actor = f.Add(0xff000001);
  REQUIRE_THROWS_WITH(f.Run(actor), Catch::Matchers::ContainsSubstring(error));
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE(
  "Resolved self property operands preserve the executing script binding",
  "[Quest][QuestVM][MethodDispatch]")
{
  Fixture f;
  auto sibling = MethodScript(f, "OtherBinding", "Quest", true);
  Object::PropInfo property;
  property.name = "Count";
  property.type = "Int";
  property.flags = 7;
  property.autoVarName = "counter";
  f.fixture->objectTable[0].properties.push_back(property);
  sibling->objectTable[0].properties.push_back(property);
  sibling->objectTable[0].variables.push_back(
    { "counter", "Int", 0, VarValue(99) });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_PropSet,
      { VarValue("Count"), Id("self"), VarValue(17) } },
    { FunctionCode::kOp_PropGet,
      { VarValue("Count"), Id("self"), Id("counter") } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  auto& actor = f.Add(0xff000001);
  REQUIRE(f.Run(actor));
  REQUIRE(MethodResult(actor) == 17);
  const auto state = QuestJournal::ScriptState(actor);
  REQUIRE_FALSE(
    state["scripts"]["4e50d:Skyrim.esm/otherbinding"]["values"].contains(
      "otherbinding/counter"));
}

namespace {
void InventoryFragment(Fixture& f, uint32_t target = 0x14, uint32_t item = 0xf)
{
  BaseScripts(f);
  f.Fragment().locals.push_back({ "target", "ObjectReference" });
  f.Fragment().locals.push_back({ "item", "Form" });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallStatic,
      { VarValue("Game"), VarValue("GetForm"), Id("target"), VarValue(1),
        VarValue(static_cast<int32_t>(target)) } },
    { FunctionCode::kOp_CallStatic,
      { VarValue("Game"), VarValue("GetForm"), Id("item"), VarValue(1),
        VarValue(static_cast<int32_t>(item)) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("AddItem"), Id("target"), Id("temp"), VarValue(3), Id("item"),
        VarValue(5), VarValue(true) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetItemCount"), Id("target"), Id("counter"), VarValue(1),
        Id("item") } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
}

MpActor& BoundBalgruuf(Fixture& f, MpActor& owner, uint32_t id = 0xff002010)
{
  f.server.worldState.AddForm(
    std::make_unique<MpActor>(
      LocationalData{ { 1, 2, 3 }, { 0, 0, 0 }, FormDesc::Tamriel() },
      FormCallbacks::DoNothing(), 0x13bbd),
    id);
  auto& copy = f.server.worldState.GetFormAt<MpActor>(id);
  copy.SetWorldInstance(owner.GetWorldInstance());
  copy.SetInventory(Inventory().AddItem(0xf, 3));
  CampaignReferenceBinding::Bind(owner, 0x1a677, copy);
  return copy;
}

void InventoryAlias(Fixture& f, bool fail = false)
{
  espm::QuestScriptData::Alias binding;
  binding.object.type = 1;
  binding.object.formId = kQuest;
  binding.object.alias = 4;
  binding.version = 5;
  binding.objectFormat = 2;
  binding.scripts.push_back({ "InventoryAliasFixture", 0, {} });
  f.metadata.aliases.push_back(binding);
  auto script = std::make_shared<PexScript>();
  script->source = "InventoryAliasFixture";
  Object object;
  object.NameIndex = script->source;
  object.parentClassName = "ReferenceAlias";
  object.variables.push_back({ "received", "Int", 0, VarValue(0) });
  FunctionInfo event;
  event.valid = true;
  event.returnType = "None";
  event.params = { { "item", "Form" },
                   { "count", "Int" },
                   { "reference", "ObjectReference" },
                   { "source", "ObjectReference" } };
  event.locals.push_back({ "temp", "None" });
  event.code.instructions = {
    { FunctionCode::kOp_IAdd,
      { Id("received"), Id("received"), Id("count") } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  if (fail)
    event.code.instructions.insert(
      event.code.instructions.end() - 1,
      { FunctionCode::kOp_CallMethod,
        { VarValue("UnsupportedInventoryEvent"), Id("self"), Id("temp"),
          VarValue(0) } });
  object.states.push_back({ "", { { "OnItemAdded", event } } });
  script->objectTable.push_back(object);
  f.extraScripts.push_back(script);
}
}

TEST_CASE("Campaign inventory natives stage rewards with the host journal",
          "[Quest][CampaignInventory]")
{
  Fixture f;
  const uint32_t item = GENERATE(0xfu, 0x3c514u); // Gold and the Riften chest key.
  InventoryFragment(f, 0x14, item);
  auto& owner = f.Add(0xff002001);
  auto& guest = f.Add(0xff002002);
  owner.SetInventory(Inventory().AddItem(item, 10));
  guest.SetInventory(Inventory().AddItem(item, 30));
  const auto instance =
    "campaign:" + std::to_string(owner.GetFormId()) + ":fixture";
  owner.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  REQUIRE(f.Run(guest));
  REQUIRE(owner.GetInventory().GetItemCount(item) == 15);
  REQUIRE(guest.GetInventory().GetItemCount(item) == 30);
  REQUIRE(Counter(owner) == 15);
  REQUIRE_FALSE(f.Run(guest));
  REQUIRE(owner.GetInventory().GetItemCount(item) == 15);
  f.Fragment().code.instructions.insert(
    f.Fragment().code.instructions.end() - 1,
    { FunctionCode::kOp_CallMethod,
      { VarValue("MissingAfterReward"), Id("self"), Id("temp"),
        VarValue(0) } });
  const auto before = QuestJournal::ScriptState(owner);
  REQUIRE_THROWS(f.Run(guest, 20));
  REQUIRE(owner.GetInventory().GetItemCount(item) == 15);
  REQUIRE(QuestJournal::Get(owner, kQuest).at("stage") == 10);
  REQUIRE(QuestJournal::ScriptState(owner) == before);
}

TEST_CASE("Original leveled gold rewards use the visited owner's saved level",
          "[Quest][CampaignInventory]")
{
  Fixture f;
  InventoryFragment(f, 0x14, 0x4a41b);
  auto& instructions = f.Fragment().code.instructions;
  instructions.erase(instructions.end() - 2); // GetItemCount expects a base.
  auto& owner = f.Add(0xff002001, 41);
  auto& guest = f.Add(0xff002002, 42);
  QuestJournal::InitializeNewStory(owner, 73);
  QuestJournal::InitializeNewStory(guest, 91);
  const auto saved = [](MpActor& actor) {
    return nlohmann::json::parse(
      actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty));
  };
  const auto fresh = saved(owner);
  REQUIRE(fresh.at("rewardContext").at("creationBase") == "7:Skyrim.esm");
  REQUIRE(fresh.at("rewardContext").at("level") == 1);
  const auto level = GENERATE(0u, 1u, 9u, 10u, 19u, 20u, 30u, 40u);
  auto restored = fresh;
  if (level)
    restored["rewardContext"]["level"] = level;
  else
    restored.erase("rewardContext"); // Save from before player levels existed.
  owner.SetPropertyValueDump(QuestJournal::kProperty, restored.dump(), false,
                             false);
  const auto instance =
    "campaign:" + std::to_string(owner.GetFormId()) + ":fixture";
  owner.SetWorldInstance(instance);
  guest.SetWorldInstance(instance);
  const auto guestBefore = saved(guest);
  const auto before = owner.GetInventory();
  if (!level) {
    REQUIRE_THROWS_WITH(
      f.Run(guest),
      Catch::Matchers::ContainsSubstring("saved campaign player level"));
    REQUIRE(saved(owner) == restored);
    REQUIRE(owner.GetInventory() == before);
    return;
  }
  instructions.insert(instructions.end() - 1,
                      { FunctionCode::kOp_CallMethod,
                        { VarValue("MissingAfterReward"), Id("self"),
                          Id("temp"), VarValue(0) } });
  REQUIRE_THROWS(f.Run(guest));
  REQUIRE(saved(owner) == restored);
  REQUIRE(owner.GetInventory() == before);
  instructions.erase(instructions.end() - 2);
  REQUIRE(f.Run(guest));
  const auto each = level < 10 ? 500
    : level < 20               ? 750
    : level < 30               ? 1000
    : level < 40               ? 1250
                               : 1500;
  REQUIRE(owner.GetInventory().GetItemCount(0xf) ==
          before.GetItemCount(0xf) + 5 * each);
  REQUIRE(owner.GetInventory().GetItemCount(0x4a41b) == 0);
  REQUIRE(saved(owner).at("rewardContext").at("roll") == 1);
  REQUIRE(saved(guest) == guestBefore);
  REQUIRE_FALSE(f.Run(guest));
  REQUIRE(saved(owner).at("rewardContext").at("roll") == 1);
}

TEST_CASE("NPC inventory events update the bound campaign alias atomically",
          "[Quest][CampaignInventory]")
{
  Fixture f;
  InventoryFragment(f, 0x1a677);
  const bool fail = GENERATE(false, true);
  InventoryAlias(f, fail);
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& npc = BoundBalgruuf(f, owner);
  if (fail) {
    REQUIRE_THROWS_WITH(
      f.Run(owner),
      Catch::Matchers::ContainsSubstring("UnsupportedInventoryEvent"));
    REQUIRE(npc.GetInventory().GetItemCount(0xf) == 3);
    REQUIRE(QuestJournal::Get(owner, kQuest).at("stage") == 0);
    REQUIRE(QuestJournal::ScriptState(owner).empty());
  } else {
    REQUIRE(f.Run(owner));
    REQUIRE(npc.GetInventory().GetItemCount(0xf) == 8);
    REQUIRE(Counter(owner) == 8);
    const auto saved = QuestJournal::ScriptState(owner);
    REQUIRE(saved["scripts"]["4e50d:Skyrim.esm/alias:4/inventoryaliasfixture"]
                 ["values"]["inventoryaliasfixture/received"]["value"] == 5);
  }
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(0x1a677));
}

TEST_CASE("Private inventory routes past unrelated running new-game quests",
          "[Quest][CampaignInventory]")
{
  Fixture f;
  InventoryFragment(f, 0x1a677);
  InventoryAlias(f, false);
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& npc = BoundBalgruuf(f, owner);
  const bool matchingUnenrolledRole = GENERATE(false, true);
  owner.SetPropertyValueDump(
    QuestJournal::kEnabled,
    R"(["4e50d:Skyrim.esm","53306:Skyrim.esm","10074f:Skyrim.esm"])", false,
    false);
  for (auto id : { 0x53306, 0x10074f })
    REQUIRE(QuestJournal::Apply(owner, { { "quest", id }, { "op", "start" } }));
  QuestVmState vm(QuestJournal::ScriptState(owner), {}, {});
  vm.SetAliasBinding("53306:Skyrim.esm/alias:0",
                     matchingUnenrolledRole ? "1a677:Skyrim.esm"
                                            : "19dd3:Skyrim.esm");
  vm.SetAliasBinding("53306:Skyrim.esm/alias:1", "19e03:Skyrim.esm");
  QuestJournal::Atomic(
    owner, [&] { QuestJournal::SetScriptState(owner, vm.Save()); });
  owner.SetPropertyValueDump(QuestJournal::kEnabled, R"(["4e50d:Skyrim.esm"])",
                             false, false);
  const auto before = QuestJournal::Snapshot(owner);
  if (matchingUnenrolledRole) {
    REQUIRE_THROWS_WITH(
      f.Run(owner), Catch::Matchers::ContainsSubstring("adapter is not enabled"));
    REQUIRE(QuestJournal::Snapshot(owner) == before);
    REQUIRE(npc.GetInventory().GetItemCount(0xf) == 3);
  } else {
    REQUIRE(f.Run(owner));
    REQUIRE(npc.GetInventory().GetItemCount(0xf) == 8);
    REQUIRE(Counter(owner) == 8);
    REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(0x19dd3));
    REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(0x19e03));
  }
}

TEST_CASE(
  "Inventory transfers retain extra data and never cross campaign copies",
  "[Quest][CampaignInventory]")
{
  Fixture f;
  InventoryFragment(f);
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& npc = BoundBalgruuf(f, owner);
  Inventory::Entry named(0xf, 7);
  named.name = "Marked gold";
  named.health = 0.5f;
  Inventory inventory;
  inventory.AddItems({ { 0xf, 2 }, named });
  owner.SetInventory(inventory);
  f.Fragment().locals.push_back({ "destination", "ObjectReference" });
  auto& code = f.Fragment().code.instructions;
  code.erase(code.begin() + 2, code.end());
  code.push_back({ FunctionCode::kOp_CallStatic,
                   { VarValue("Game"), VarValue("GetForm"), Id("destination"),
                     VarValue(1), VarValue(0x1a677) } });
  code.push_back(
    { FunctionCode::kOp_CallMethod,
      { VarValue("RemoveItem"), Id("target"), Id("temp"), VarValue(4),
        Id("item"), VarValue(20), VarValue(true), Id("destination") } });
  code.push_back({ FunctionCode::kOp_Return, { VarValue::None() } });
  REQUIRE(f.Run(owner));
  REQUIRE(owner.GetInventory().IsEmpty());
  REQUIRE(npc.GetInventory().GetItemCount(0xf) == 12);
  REQUIRE(npc.GetInventory().entries.size() == 2);
  REQUIRE(npc.GetInventory().entries[1] == named);
  npc.SetWorldInstance("");
  const auto before = QuestJournal::Snapshot(owner);
  REQUIRE_THROWS_WITH(f.Run(owner, 20),
                      Catch::Matchers::ContainsSubstring("not materialized"));
  REQUIRE(QuestJournal::Snapshot(owner) == before);
  REQUIRE(npc.GetInventory().GetItemCount(0xf) == 12);
}

TEST_CASE("Campaign reference bindings reject collisions and survive reload",
          "[Quest][CampaignInventory]")
{
  Fixture f;
  auto& owner = f.Add(0xff002001);
  auto& stranger = f.Add(0xff002002);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& copy = BoundBalgruuf(f, owner);
  REQUIRE(&CampaignReferenceBinding::Resolve(owner, 0x1a677) == &copy);
  REQUIRE_THROWS_WITH(
    copy.SendPapyrusEvent("OnInit"),
    Catch::Matchers::ContainsSubstring("campaign event dispatcher"));
  REQUIRE_THROWS_WITH(
    f.server.worldState.SendPapyrusEvent(&copy, "OnInit", nullptr, 0),
    Catch::Matchers::ContainsSubstring("campaign event dispatcher"));
  REQUIRE_THROWS(CampaignReferenceBinding::Resolve(stranger, 0x1a677));
  REQUIRE_THROWS(BoundBalgruuf(f, owner, 0xff002011));
  REQUIRE_THROWS(CampaignReferenceBinding::Bind(owner, 0x14, copy));
  REQUIRE_THROWS(CampaignReferenceBinding::Bind(owner, 0x1a677, owner));
  Fixture restarted;
  auto& restored = restarted.Add(owner.GetFormId());
  RestoreCharacter(owner, restored);
  restarted.server.worldState.AddForm(
    std::make_unique<MpActor>(
      LocationalData{ { 1, 2, 3 }, { 0, 0, 0 }, FormDesc::Tamriel() },
      FormCallbacks::DoNothing(), 0x13bbd),
    copy.GetFormId());
  auto& reloaded =
    restarted.server.worldState.GetFormAt<MpActor>(copy.GetFormId());
  RestoreCharacter(copy, reloaded);
  REQUIRE(&CampaignReferenceBinding::Resolve(restored, 0x1a677) == &reloaded);
}

TEST_CASE("Reusing a character form ID cannot inherit its old campaign copies",
          "[Quest][CampaignInventory]")
{
  Fixture f;
  auto& owner = f.Add(0xff002001);
  const auto id = owner.GetFormId();
  const auto instance = "campaign:" + std::to_string(id) + ":fixture";
  owner.SetWorldInstance(instance);
  BoundBalgruuf(f, owner);
  f.server.worldState.DestroyForm(id);
  auto& replacement = f.Add(id);
  replacement.SetWorldInstance(instance);
  REQUIRE_THROWS_WITH(CampaignReferenceBinding::Resolve(replacement, 0x1a677),
                      Catch::Matchers::ContainsSubstring("not materialized"));
}

TEST_CASE("Inventory events inherit active-state handlers independently per "
          "attachment",
          "[Quest][CampaignInventory]")
{
  Fixture f;
  InventoryFragment(f, 0x1a677);
  InventoryAlias(f);
  auto parent = f.extraScripts.back();
  parent->source = "InventoryEventBase";
  auto& object = parent->objectTable[0];
  object.NameIndex = parent->source;
  auto active = object.states[0].functions[0].function;
  active.code.instructions[0].args[2] = VarValue(50);
  object.states.push_back({ "busy", { { "OnItemAdded", active } } });
  for (const std::string name :
       { "InventoryAliasFixture", "OtherInventoryAlias" }) {
    auto child = std::make_shared<PexScript>();
    child->source = name;
    Object definition;
    definition.NameIndex = name;
    definition.parentClassName = parent->source;
    definition.autoStateName = "BUSY";
    child->objectTable.push_back(definition);
    f.extraScripts.push_back(child);
  }
  f.metadata.aliases[0].scripts.push_back({ "OtherInventoryAlias", 0, {} });
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& npc = BoundBalgruuf(f, owner);
  REQUIRE(f.Run(owner));
  REQUIRE(npc.GetInventory().GetItemCount(0xf) == 8);
  const auto state = QuestJournal::ScriptState(owner);
  for (const std::string name :
       { "inventoryaliasfixture", "otherinventoryalias" })
    REQUIRE(state["scripts"]["4e50d:Skyrim.esm/alias:4/" + name]["values"]
                 ["inventoryeventbase/received"]["value"] == 50);
}

TEST_CASE(
  "Self-generating inventory events cannot publish an unbounded reward",
  "[Quest][CampaignInventory]")
{
  Fixture f;
  InventoryFragment(f, 0x1a677);
  InventoryAlias(f);
  auto& event =
    f.extraScripts.back()->objectTable[0].states[0].functions[0].function;
  event.locals.push_back({ "target", "ObjectReference" });
  event.code.instructions.insert(
    event.code.instructions.end() - 1,
    { { FunctionCode::kOp_CallMethod,
        { VarValue("GetReference"), Id("self"), Id("target"), VarValue(0) } },
      { FunctionCode::kOp_CallMethod,
        { VarValue("AddItem"), Id("target"), Id("temp"), VarValue(3),
          Id("item"), VarValue(1), VarValue(true) } } });
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& npc = BoundBalgruuf(f, owner);
  REQUIRE_THROWS(f.Run(owner));
  REQUIRE(npc.GetInventory().GetItemCount(0xf) == 3);
  REQUIRE(QuestJournal::Get(owner, kQuest).at("stage") == 0);
  REQUIRE(QuestJournal::ScriptState(owner).empty());
}

namespace {
MpObjectReference& BoundTrigger(Fixture& f, MpActor& owner)
{
  auto& world = f.server.worldState;
  const auto source =
    world.GetEspm().GetBrowser().LookupById(kScriptedReference);
  const auto data = reinterpret_cast<const espm::REFR*>(source.rec)
                      ->GetData(world.GetEspmCache());
  const auto base = source.ToGlobalId(data.baseId);
  const auto type =
    world.GetEspm().GetBrowser().LookupById(base).rec->GetType().ToString();
  constexpr uint32_t id = 0xff002020;
  world.AddForm(
    std::make_unique<MpObjectReference>(
      LocationalData{ { 1, 2, 3 }, { 0, 0, 0 }, FormDesc::Tamriel() },
      FormCallbacks::DoNothing(), base, type.c_str()),
    id);
  auto& copy = world.GetFormAt<MpObjectReference>(id);
  copy.SetWorldInstance(owner.GetWorldInstance());
  copy.SetInventory(Inventory());
  CampaignReferenceBinding::Bind(owner, kScriptedReference, copy);
  return copy;
}

void ReferenceLoadFixture(Fixture& f)
{
  ReferenceFixture(f);
  auto& state = f.extraScripts.back()->objectTable[0].states[0];
  for (const auto& [name, increment] :
       std::vector<std::pair<std::string, int>>{
         { "OnInit", 100 }, { "OnCellLoad", 10 }, { "OnLoad", 1 } }) {
    FunctionInfo handler;
    handler.valid = true;
    handler.returnType = "None";
    handler.locals = { { "player", "Actor" },
                       { "gold", "Form" },
                       { "temp", "None" } };
    handler.code.instructions = {
      { FunctionCode::kOp_IAdd,
        { Id("counter"), Id("counter"), VarValue(increment) } },
      { FunctionCode::kOp_Return, { VarValue::None() } }
    };
    if (name == "OnInit") {
      handler.code.instructions.insert(
        handler.code.instructions.end() - 1,
        { { FunctionCode::kOp_CallStatic,
            { VarValue("Game"), VarValue("GetPlayer"), Id("player"),
              VarValue(0) } },
          { FunctionCode::kOp_CallStatic,
            { VarValue("Game"), VarValue("GetForm"), Id("gold"), VarValue(1),
              VarValue(0xf) } },
          { FunctionCode::kOp_CallMethod,
            { VarValue("AddItem"), Id("player"), Id("temp"), VarValue(3),
              Id("gold"), VarValue(5), VarValue(true) } } });
    }
    state.functions.push_back({ name, handler });
  }
}
}

TEST_CASE("Only a rendering-only loaded-model guard is projected",
          "[Quest][ReferenceLifecycle][CampaignModelMotion]")
{
  Fixture f;
  auto& world = f.server.worldState;
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  VirtualMachine vm(QuestScriptRuntime::LoadScripts(world));
  const auto script = vm.GetPexByName("defaultDisableHavokOnLoad").fn();
  const auto& object = script->objectTable.at(0);
  // Keep the original string table alive while testing a modified winning
  // ObjectReference definition in a second VM.
  const auto parent = vm.GetPexByName("ObjectReference").fn();
  auto changed = std::make_shared<PexScript>();
  changed->objectTable = parent->objectTable;
  for (auto& state : changed->objectTable[0].states)
    for (auto& named : state.functions)
      if (!Utils::stricmp(named.name.c_str(), "Is3DLoaded"))
        named.function.flags = 0;
  VirtualMachine overrideVm(
    { { "ObjectReference", [changed] { return changed; } } });
  size_t verified = 0;
  for (const auto& state : object.states) {
    for (const auto& fn : state.functions) {
      auto name = fn.name;
      std::transform(name.begin(), name.end(), name.begin(), ::tolower);
      if (name != "onload" && name != "oncellattach")
        continue;
      auto body = fn.function;
      CampaignModelMotion::Prepare(overrideVm, object, name.c_str(), body);
      REQUIRE(body.code.instructions[3].op == FunctionCode::kOp_CallMethod);
      CampaignModelMotion::Prepare(vm, object, name.c_str(), body);
      REQUIRE(body.code.instructions.size() == 9);
      REQUIRE(body.code.instructions[3].op == FunctionCode::kOp_Jump);
      REQUIRE(std::string(
                static_cast<const char*>(body.code.instructions[7].args[0])) ==
              CampaignModelMotion::kRequest);
      body = fn.function;
      body.code.instructions[5].args[1] = VarValue(2);
      CampaignModelMotion::Prepare(vm, object, name.c_str(), body);
      REQUIRE(body.code.instructions[3].op == FunctionCode::kOp_CallMethod);
      body = fn.function;
      body.code.instructions[7].args[5] = VarValue(false);
      CampaignModelMotion::Prepare(vm, object, name.c_str(), body);
      REQUIRE(body.code.instructions[3].op == FunctionCode::kOp_CallMethod);
      body = fn.function;
      body.code.instructions.push_back(
        { FunctionCode::kOp_Return, { VarValue::None() } });
      CampaignModelMotion::Prepare(vm, object, name.c_str(), body);
      REQUIRE(body.code.instructions[3].op == FunctionCode::kOp_CallMethod);
      ++verified;
    }
  }
  REQUIRE(verified == 2);
}

TEST_CASE("Riften's private dishes run their original load and retain the "
          "correct copy",
          "[Quest][ReferenceLifecycle][CampaignModelMotion]")
{
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  auto& world = server.worldState;
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  constexpr uint32_t cell = 0xa8b23, platter = 0xe830c;
  const auto make = [&](uint32_t id, int profile) -> MpActor& {
    server.CreateActor(id, { 426, 657, 256 }, 0, cell, profile);
    return world.GetFormAt<MpActor>(id);
  };
  auto& owner = make(0xff002001, 41);
  auto& guest = make(0xff002002, 42);
  auto& other = make(0xff002003, 43);
  const auto room = [](MpActor& a) {
    return "campaign:" + std::to_string(a.GetFormId()) + ":riften";
  };
  owner.SetWorldInstance(room(owner));
  other.SetWorldInstance(room(other));
  const auto owned =
    CampaignReferenceFactory::Ensure(owner, { platter }, 1).at(0);
  const auto separate =
    CampaignReferenceFactory::Ensure(other, { platter }, 1).at(0);
  REQUIRE(owned != separate);
  guest.SetWorldInstance(owner.GetWorldInstance());
  const auto guestLedger =
    guest.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  QuestScriptRuntime::ExecuteReferenceLoad(guest, platter);
  QuestScriptRuntime::ExecuteReferenceLoad(other, platter);
  const auto ledger = [](MpActor& a) {
    return nlohmann::json::parse(
      a.GetDynamicFields().GetValueDump(QuestJournal::kProperty));
  };
  REQUIRE(ledger(owner).at("modelKeyframes").at("e830c:Skyrim.esm") == owned);
  REQUIRE(ledger(other).at("modelKeyframes").at("e830c:Skyrim.esm") ==
          separate);
  REQUIRE(guest.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          guestLedger);
  const auto before = ledger(owner);
  QuestScriptRuntime::ExecuteReferenceLoad(owner, platter);
  REQUIRE(ledger(owner) == before);
}

TEST_CASE("Campaign reference initialization rewards run once across reloads",
          "[Quest][ReferenceLifecycle]")
{
  Fixture f;
  ReferenceLoadFixture(f);
  auto& owner = f.Add(0xff002001);
  auto& guest = f.Add(0xff002002);
  const auto phase =
    "campaign:" + std::to_string(owner.GetFormId()) + ":fixture";
  owner.SetWorldInstance(phase);
  guest.SetWorldInstance(phase);
  owner.SetInventory(Inventory());
  guest.SetInventory(Inventory());
  auto& copy = BoundTrigger(f, owner);
  REQUIRE_FALSE(QuestJournal::ReferenceInitialized(owner, kScriptedReference));
  REQUIRE_THROWS(
    QuestJournal::MarkReferenceInitialized(owner, kScriptedReference));
  QuestScriptRuntime::ExecuteReferenceLoad(guest, kScriptedReference,
                                           f.Scripts());
  REQUIRE(SavedReferenceCounter(owner) == 111);
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
  REQUIRE(guest.GetInventory().GetItemCount(0xf) == 0);
  REQUIRE(QuestJournal::ReferenceInitialized(owner, kScriptedReference));
  REQUIRE_FALSE(QuestJournal::Snapshot(owner).contains("referenceInit"));
  QuestScriptRuntime::ExecuteReferenceLoad(owner, kScriptedReference,
                                           f.Scripts());
  REQUIRE(SavedReferenceCounter(owner) == 122);
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);

  Fixture restarted;
  ReferenceLoadFixture(restarted);
  // The copy must restore before its owner without executing scripts or
  // initializing the owner's history as a side effect of database iteration.
  restarted.server.worldState.LoadChangeForm(copy.GetChangeForm(),
                                             FormCallbacks::DoNothing());
  // Match PartOne's startup path: saved players are disabled until login.
  // Enabling inside a trigger also requires the separate trigger dispatcher.
  auto ownerSave = owner.GetChangeForm();
  ownerSave.profileId = 42;
  ownerSave.isDisabled = true;
  restarted.server.worldState.LoadChangeForm(ownerSave,
                                             FormCallbacks::DoNothing());
  auto& restored =
    restarted.server.worldState.GetFormAt<MpActor>(owner.GetFormId());
  auto& reloaded =
    restarted.server.worldState.GetFormAt<MpObjectReference>(copy.GetFormId());
  REQUIRE(CampaignReferenceBinding::Context(reloaded).first == &restored);
  REQUIRE(CampaignReferenceBinding::Context(reloaded).second ==
          kScriptedReference);
  REQUIRE(SavedReferenceCounter(restored) == 122);
  QuestScriptRuntime::ExecuteReferenceLoad(restored, kScriptedReference,
                                           restarted.Scripts());
  REQUIRE(SavedReferenceCounter(restored) == 133);
  REQUIRE(restored.GetInventory().GetItemCount(0xf) == 5);
  REQUIRE(QuestJournal::ReferenceInitialized(restored, kScriptedReference));
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest).empty());
  REQUIRE_FALSE(QuestJournal::ReferenceInitialized(guest, kScriptedReference));
}

TEST_CASE("Failed campaign load rolls back initialization and permits retry",
          "[Quest][ReferenceLifecycle]")
{
  Fixture f;
  ReferenceLoadFixture(f);
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  owner.SetInventory(Inventory());
  BoundTrigger(f, owner);
  auto& load =
    f.extraScripts.back()->objectTable[0].states[0].functions.back().function;
  load.code.instructions.insert(load.code.instructions.end() - 1,
                                { FunctionCode::kOp_CallMethod,
                                  { VarValue("UnsupportedLoadEffect"),
                                    Id("self"), Id("temp"), VarValue(0) } });
  const auto before =
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceLoad(
    owner, kScriptedReference, f.Scripts()));
  REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE_FALSE(QuestJournal::ReferenceInitialized(owner, kScriptedReference));
  REQUIRE(QuestJournal::ScriptState(owner).empty());
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 0);
  load.code.instructions.erase(load.code.instructions.end() - 2);
  QuestScriptRuntime::ExecuteReferenceLoad(owner, kScriptedReference,
                                           f.Scripts());
  REQUIRE(SavedReferenceCounter(owner) == 111);
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
}

namespace {
FunctionInfo InteractionHandler(bool reward = true)
{
  FunctionInfo handler;
  handler.valid = true;
  handler.returnType = "None";
  handler.params = { { "source", "ObjectReference" } };
  handler.locals = { { "gold", "Form" }, { "temp", "None" } };
  handler.code.instructions = {
    { FunctionCode::kOp_IAdd, { Id("counter"), Id("counter"), VarValue(1) } },
    { FunctionCode::kOp_Assign, { Id("lastSource"), Id("source") } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("GetFormID"), Id("source"), Id("sourceId"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  if (reward)
    handler.code.instructions.insert(
      handler.code.instructions.end() - 1,
      { { FunctionCode::kOp_CallStatic,
          { VarValue("Game"), VarValue("GetForm"), Id("gold"), VarValue(1),
            VarValue(0xf) } },
        { FunctionCode::kOp_CallMethod,
          { VarValue("AddItem"), Id("source"), Id("temp"), VarValue(3),
            Id("gold"), VarValue(2), VarValue(true) } } });
  return handler;
}

void InteractionFixture(Fixture& f)
{
  ReferenceLoadFixture(f);
  auto& object = f.extraScripts.back()->objectTable[0];
  object.variables.push_back({ "sourceId", "Int", 0, VarValue(0) });
  object.variables.push_back(
    { "lastSource", "ObjectReference", 0, VarValue::None() });
  for (const auto* name : { "OnActivate", "OnTriggerEnter", "OnTriggerLeave",
                            "OnTrigger", "SkympOnActivateClose" })
    object.states[0].functions.push_back({ name, InteractionHandler() });
}
}

TEST_CASE("Private interactions use the host PlayerRef for party guests",
          "[Quest][ReferenceEvents]")
{
  const auto* name = GENERATE("OnActivate", "OnTriggerEnter", "OnTriggerLeave",
                              "OnTrigger", "SkympOnActivateClose");
  Fixture f;
  InteractionFixture(f);
  auto& owner = f.Add(0xff002001);
  auto& guest = f.Add(0xff002002);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  guest.SetWorldInstance(owner.GetWorldInstance());
  owner.SetInventory(Inventory());
  guest.SetInventory(Inventory());
  auto& copy = BoundTrigger(f, owner);
  auto source = guest.ToVarValue();
  REQUIRE_THROWS_WITH(QuestScriptRuntime::ExecuteReferenceEvent(
                        copy, name, &source, 1, f.Scripts()),
                      Catch::Matchers::ContainsSubstring("initialization"));
  QuestScriptRuntime::ExecuteReferenceLoad(owner, kScriptedReference,
                                           f.Scripts());
  QuestScriptRuntime::ExecuteReferenceEvent(copy, name, &source, 1,
                                            f.Scripts());
  REQUIRE(SavedReferenceCounter(owner) == 112);
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 7);
  REQUIRE(guest.GetInventory().GetItemCount(0xf) == 0);
  const auto values =
    QuestJournal::ScriptState(owner)["scripts"][kReferenceState]["values"];
  REQUIRE(values["defaultsetstagetrigscript/sourceid"]["value"] == 0x14);
  REQUIRE(values["defaultsetstagetrigscript/lastsource"]["value"] ==
          "14:Skyrim.esm");
  REQUIRE(MpFormGameObject(&copy).ListActivePexInstances().empty());
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::ScriptState(guest).empty());
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(copy, name, &source,
                                                           1, f.Scripts()));
  REQUIRE(SavedReferenceCounter(owner) == 112);
}

TEST_CASE("Private interaction sources resolve to their original NPC identity",
          "[Quest][ReferenceEvents]")
{
  Fixture f;
  InteractionFixture(f);
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  owner.SetInventory(Inventory());
  auto& copy = BoundTrigger(f, owner);
  auto& npc = BoundBalgruuf(f, owner);
  QuestScriptRuntime::ExecuteReferenceLoad(owner, kScriptedReference,
                                           f.Scripts());
  auto source = npc.ToVarValue();
  QuestScriptRuntime::ExecuteReferenceEvent(copy, "OnTriggerEnter", &source, 1,
                                            f.Scripts());
  REQUIRE(SavedReferenceCounter(owner) == 112);
  REQUIRE(npc.GetInventory().GetItemCount(0xf) == 5);
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
  const auto values =
    QuestJournal::ScriptState(owner)["scripts"][kReferenceState]["values"];
  REQUIRE(values["defaultsetstagetrigscript/sourceid"]["value"] == 0x1a677);
  REQUIRE(values["defaultsetstagetrigscript/lastsource"]["value"] ==
          "1a677:Skyrim.esm");
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(0x1a677));
}

TEST_CASE("Failed interaction handlers roll back state and inventory rewards",
          "[Quest][ReferenceEvents]")
{
  Fixture f;
  InteractionFixture(f);
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  owner.SetInventory(Inventory());
  auto& copy = BoundTrigger(f, owner);
  QuestScriptRuntime::ExecuteReferenceLoad(owner, kScriptedReference,
                                           f.Scripts());
  auto& handler =
    f.extraScripts.back()->objectTable[0].states[0].functions.back().function;
  handler.code.instructions.insert(
    handler.code.instructions.end() - 1,
    { FunctionCode::kOp_CallMethod,
      { VarValue("UnsupportedInteractionEffect"), Id("self"), Id("temp"),
        VarValue(0) } });
  const auto before =
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  auto source = owner.ToVarValue();
  REQUIRE_THROWS_WITH(
    QuestScriptRuntime::ExecuteReferenceEvent(copy, "SkympOnActivateClose",
                                              &source, 1, f.Scripts()),
    Catch::Matchers::ContainsSubstring("UnsupportedInteractionEffect"));
  REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
  handler.code.instructions.erase(handler.code.instructions.end() - 2);
  QuestScriptRuntime::ExecuteReferenceEvent(copy, "SkympOnActivateClose",
                                            &source, 1, f.Scripts());
  REQUIRE(SavedReferenceCounter(owner) == 112);
  REQUIRE(owner.GetInventory().GetItemCount(0xf) == 7);
}

TEST_CASE("Campaign event ingress rejects unsupported and foreign arguments",
          "[Quest][ReferenceEvents]")
{
  Fixture f;
  InteractionFixture(f);
  auto& owner = f.Add(0xff002001);
  auto& stranger = f.Add(0xff002002);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  stranger.SetWorldInstance(
    "campaign:" + std::to_string(stranger.GetFormId()) + ":fixture");
  auto& copy = BoundTrigger(f, owner);
  auto source = owner.ToVarValue();
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(
    copy, "OnDeath", &source, 1, f.Scripts()));
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(
    copy, nullptr, &source, 1, f.Scripts()));
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(
    copy, "OnActivate", nullptr, 1, f.Scripts()));
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(
    copy, "OnActivate", &source, 2, f.Scripts()));
  const auto logical = std::make_shared<CampaignFormObject>(
    espm::LookupResult{}, owner.GetFormId(), 0x14);
  for (auto argument : { VarValue::None(), VarValue(0x14),
                         stranger.ToVarValue(), VarValue(logical.get()) }) {
    REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(
      copy, "OnActivate", &argument, 1, f.Scripts()));
  }
  // An unbound NPC in the same instance is not a campaign reference.
  f.server.worldState.AddForm(
    std::make_unique<MpActor>(
      LocationalData{ { 1, 2, 3 }, { 0, 0, 0 }, FormDesc::Tamriel() },
      FormCallbacks::DoNothing(), 0x13bbd),
    0xff002030);
  auto& unbound = f.server.worldState.GetFormAt<MpActor>(0xff002030);
  unbound.SetWorldInstance(owner.GetWorldInstance());
  auto argument = unbound.ToVarValue();
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(
    copy, "OnActivate", &argument, 1, f.Scripts()));
  // An ordinarily loadable door, unlike protected/unique vanilla NPCs.
  constexpr uint32_t staleSource = 87048;
  const auto shared = f.server.worldState.LookupFormById(staleSource);
  REQUIRE(shared);
  auto expired = shared->ToVarValue();
  f.server.worldState.DestroyForm(staleSource);
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(staleSource));
  REQUIRE_THROWS(QuestScriptRuntime::ExecuteReferenceEvent(
    copy, "OnActivate", &expired, 1, f.Scripts()));
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(staleSource));
  REQUIRE(QuestJournal::ScriptState(owner).empty());
}

TEST_CASE("Private interactions dispatch to matching running quest aliases",
          "[Quest][ReferenceEvents]")
{
  Fixture f;
  InteractionFixture(f);
  auto alias = std::make_shared<PexScript>();
  alias->source = "defaultsetstagealiasscript";
  Object object;
  object.NameIndex = alias->source;
  object.parentClassName = "ReferenceAlias";
  object.variables = { { "counter", "Int", 0, VarValue(0) },
                       { "sourceId", "Int", 0, VarValue(0) },
                       { "lastSource", "ObjectReference", 0,
                         VarValue::None() } };
  auto handler = InteractionHandler(false);
  const bool fail = GENERATE(false, true);
  if (fail)
    handler.code.instructions.insert(
      handler.code.instructions.end() - 1,
      { FunctionCode::kOp_CallMethod,
        { VarValue("UnsupportedAliasInteraction"), Id("self"), Id("temp"),
          VarValue(0) } });
  object.states.push_back({ "", { { "OnActivate", handler } } });
  alias->objectTable.push_back(object);
  f.extraScripts.push_back(alias);
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  owner.SetInventory(Inventory());
  auto& copy = BoundTrigger(f, owner);
  QuestScriptRuntime::ExecuteReferenceLoad(owner, kScriptedReference,
                                           f.Scripts());
  REQUIRE(
    QuestJournal::Apply(owner, { { "quest", kQuest }, { "op", "start" } }));
  // Controlled saved fills for the two scripted aliases in the owned QUST.
  // Filling these world-query aliases automatically remains unsupported.
  QuestJournal::Atomic(owner, [&] {
    QuestVmState state(QuestJournal::ScriptState(owner), {}, {});
    state.SetAliasBinding("4e50d:Skyrim.esm/alias:1", "6debb:Skyrim.esm");
    state.SetAliasBinding("4e50d:Skyrim.esm/alias:3", "14:Skyrim.esm");
    QuestJournal::SetScriptState(owner, state.Save());
  });
  const auto before =
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  auto source = owner.ToVarValue();
  if (fail) {
    REQUIRE_THROWS_WITH(
      QuestScriptRuntime::ExecuteReferenceEvent(copy, "OnActivate", &source, 1,
                                                f.Scripts()),
      Catch::Matchers::ContainsSubstring("UnsupportedAliasInteraction"));
    REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            before);
    REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
  } else {
    QuestScriptRuntime::ExecuteReferenceEvent(copy, "OnActivate", &source, 1,
                                              f.Scripts());
    const auto saved = QuestJournal::ScriptState(owner);
    for (const auto id : { 1, 3 }) {
      const auto key = "4e50d:Skyrim.esm/alias:" + std::to_string(id) +
        "/defaultsetstagealiasscript";
      const auto& values = saved.at("scripts").at(key).at("values");
      if (id == 1)
        REQUIRE(values.at("defaultsetstagealiasscript/counter").at("value") ==
                1);
      else
        REQUIRE_FALSE(values.contains("defaultsetstagealiasscript/counter"));
    }
    REQUIRE(SavedReferenceCounter(owner) == 112);
    REQUIRE(owner.GetInventory().GetItemCount(0xf) == 7);
    REQUIRE(
      QuestJournal::Apply(owner, { { "quest", kQuest }, { "op", "stop" } }));
    QuestScriptRuntime::ExecuteReferenceEvent(copy, "OnActivate", &source, 1,
                                              f.Scripts());
    REQUIRE(
      QuestJournal::ScriptState(
        owner)["scripts"]
              ["4e50d:Skyrim.esm/alias:1/defaultsetstagealiasscript"] ==
      saved["scripts"]["4e50d:Skyrim.esm/alias:1/defaultsetstagealiasscript"]);
    REQUIRE(SavedReferenceCounter(owner) == 113);
  }
}

TEST_CASE("Private native event entry never initializes the shared VM",
          "[Quest][ReferenceEvents]")
{
  Fixture f;
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& npc = BoundBalgruuf(f, owner);
  f.server.worldState.AttachScriptStorage(
    std::make_shared<BsaArchiveScriptStorage>(
      (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
        .string()
        .c_str()));
  QuestScriptRuntime::ExecuteReferenceLoad(owner, 0x1a677);
  auto source = owner.ToVarValue();
  REQUIRE_NOTHROW(npc.SendPapyrusEvent("OnActivate", &source, 1));
  REQUIRE(MpFormGameObject(&npc).ListActivePexInstances().empty());
  // Direct global-VM entry remains forbidden, even for supported events.
  REQUIRE_THROWS_WITH(
    f.server.worldState.SendPapyrusEvent(&npc, "OnActivate", &source, 1),
    Catch::Matchers::ContainsSubstring("campaign event dispatcher"));
}

TEST_CASE(
  "Private reference subscription retries failed load before replication",
  "[Quest][ReferenceLifecycle]")
{
  Fixture f;
  auto& owner = f.Add(0xff002001);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  auto& npc = BoundBalgruuf(f, owner);
  owner.RegisterProfileId(42);
  // Missing storage fails before marking the first load complete.
  REQUIRE_THROWS_WITH(MpObjectReference::Subscribe(&npc, &owner),
                      Catch::Matchers::ContainsSubstring("owned PEX storage"));
  REQUIRE_FALSE(QuestJournal::ReferenceInitialized(owner, 0x1a677));
  f.server.worldState.AttachScriptStorage(
    std::make_shared<BsaArchiveScriptStorage>(
      (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
        .string()
        .c_str()));
  REQUIRE_NOTHROW(MpObjectReference::Subscribe(&npc, &owner));
  REQUIRE(QuestJournal::ReferenceInitialized(owner, 0x1a677));
  const auto saved =
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE_NOTHROW(MpObjectReference::Subscribe(&npc, &owner));
  REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          saved);
}

namespace {
struct RuntimeIntegrationStorage
  : Viet::ISaveStorage<MpChangeForm, FormDesc, std::vector<FormDesc>>
{
  std::vector<std::vector<std::optional<MpChangeForm>>> batches;
  bool SupportsAtomicBatches() const noexcept override { return true; }
  void IterateSync(const IterateSyncCallback&) override {}
  void Upsert(std::vector<std::optional<MpChangeForm>>&& forms,
              const UpsertCallback& callback) override
  {
    batches.push_back(std::move(forms));
    callback();
  }
  void Iterate(const IterateCallback& callback,
               const std::optional<std::vector<FormDesc>>&) override
  {
    callback({});
  }
  uint32_t GetNumFinishedUpserts() const override { return batches.size(); }
  uint32_t GetNumFinishedIterates() const override { return 0; }
  void Tick() override {}
  bool GetRecycledChangeFormsBuffer(
    std::vector<std::optional<MpChangeForm>>&) override
  {
    return false;
  }
  const std::string& GetName() const override
  {
    static const std::string name = "quest-runtime-integration";
    return name;
  }
};

struct RuntimeReceiptStorage : RuntimeIntegrationStorage
{
  bool SupportsUpsertResults() const noexcept override { return true; }
  void UpsertWithResult(std::vector<std::optional<MpChangeForm>>&& forms,
                        const UpsertResultCallback& complete) override
  {
    Upsert(std::move(forms), [&] { complete(nullptr); });
  }
};

FunctionInfo RuntimeWorldHandler(bool disabled)
{
  auto handler = InteractionHandler();
  handler.locals.insert(
    handler.locals.end(),
    { { "player", "Actor" }, { "npc", "Actor" }, { "quest", "Quest" } });
  auto& code = handler.code.instructions;
  code.insert(code.end() - 1,
              { { FunctionCode::kOp_CallStatic,
                  { VarValue("Game"), VarValue("GetPlayer"), Id("player"),
                    VarValue(0) } },
                { FunctionCode::kOp_CallStatic,
                  { VarValue("Game"), VarValue("GetForm"), Id("npc"),
                    VarValue(1), VarValue(0x1a677) } } });
  for (const auto& [method, target, destination] :
       std::vector<std::tuple<const char*, const char*, const char*>>{
         { "GetPositionX", "player", "playerX" },
         { "GetPositionY", "player", "playerY" },
         { "GetPositionZ", "player", "playerZ" },
         { "IsDead", "player", "playerDead" },
         { "GetPositionX", "npc", "npcX" },
         { "GetPositionY", "npc", "npcY" },
         { "GetPositionZ", "npc", "npcZ" },
         { "IsDead", "npc", "npcDead" } }) {
    code.insert(
      code.end() - 1,
      { FunctionCode::kOp_CallMethod,
        { VarValue(method), Id(target), Id(destination), VarValue(0) } });
  }
  code.insert(code.end() - 1,
              { { FunctionCode::kOp_CallMethod,
                  { VarValue("IsDisabled"), Id("npc"), Id("wasDisabled"),
                    VarValue(0) } },
                { FunctionCode::kOp_CallMethod,
                  { VarValue(disabled ? "Disable" : "Enable"), Id("npc"),
                    Id("temp"), VarValue(1), VarValue(false) } },
                { FunctionCode::kOp_CallMethod,
                  { VarValue("IsDisabled"), Id("npc"), Id("nowDisabled"),
                    VarValue(0) } },
                { FunctionCode::kOp_CallStatic,
                  { VarValue("Game"), VarValue("GetForm"), Id("quest"),
                    VarValue(1), VarValue(static_cast<int32_t>(kQuest)) } },
                { FunctionCode::kOp_CallMethod,
                  { VarValue("SetObjectiveDisplayed"), Id("quest"), Id("temp"),
                    VarValue(2), VarValue(10), VarValue(disabled) } } });
  return handler;
}

// These controlled PEX programs deliberately use the production runtime's
// native registrations, logical PlayerRef, bound private NPC and event path.
// They establish transaction behavior, not support for any original quest.
struct RuntimeWorldFixture : Fixture
{
  std::shared_ptr<RuntimeIntegrationStorage> storage =
    std::make_shared<RuntimeIntegrationStorage>();
  MpActor *owner, *guest, *npc;
  MpObjectReference* trigger;

  RuntimeWorldFixture()
  {
    InteractionFixture(*this);
    auto& object = extraScripts.back()->objectTable[0];
    for (const auto* target : { "player", "npc" }) {
      for (const auto* axis : { "X", "Y", "Z" })
        object.variables.push_back(
          { std::string(target) + axis, "Float", 0, VarValue(0.f) });
      object.variables.push_back(
        { std::string(target) + "Dead", "Bool", 0, VarValue(false) });
    }
    for (const auto* name : { "wasDisabled", "nowDisabled" })
      object.variables.push_back({ name, "Bool", 0, VarValue(false) });
    for (auto& function : object.states[0].functions) {
      if (function.name == "OnActivate")
        function.function = RuntimeWorldHandler(true);
      if (function.name == "OnTriggerEnter")
        function.function = RuntimeWorldHandler(false);
    }
    // Game.GetForm resolves the owned QUST's VMAD bindings. Supply controlled
    // empty subclasses for those names; only the registered Quest natives
    // are exercised here, never the original quest's fragments.
    const auto record =
      server.worldState.GetEspm().GetBrowser().LookupById(kQuest);
    const auto questData = espm::QuestScriptData::Read(
      record.rec, server.worldState.GetEspmCache());
    for (const auto& binding : questData.scripts) {
      if (binding.status & 2)
        continue;
      auto script = std::make_shared<PexScript>();
      script->source = binding.name;
      Object questObject;
      questObject.NameIndex = script->source;
      questObject.parentClassName = "Quest";
      script->objectTable.push_back(questObject);
      extraScripts.push_back(script);
    }
    server.AttachSaveStorage(storage);
    owner = &Add(0xff002001);
    guest = &Add(0xff002002);
    owner->SetWorldInstance("campaign:" + std::to_string(owner->GetFormId()) +
                            ":fixture");
    guest->SetWorldInstance(owner->GetWorldInstance());
    guest->SetPosAndAngleSilent({ 1000, 2000, 3000 }, {});
    owner->SetInventory(Inventory());
    guest->SetInventory(Inventory());
    trigger = &BoundTrigger(*this, *owner);
    npc = &BoundBalgruuf(*this, *owner);
    npc->SetPosAndAngleSilent({ 4, 6, 15 }, {});
    // Model a saved campaign corpse. SetIsDead invokes the ordinary death
    // event and schedules a respawn, which visibility correctly refuses to
    // mutate until transactional respawn handling exists. Restore through the
    // same private AddForm path used by WorldState::LoadChangeForm instead.
    auto savedNpc = npc->GetChangeForm();
    savedNpc.isDead = true;
    savedNpc.actorValues.healthPercentage = 0;
    const auto npcId = npc->GetFormId();
    server.DestroyActor(npcId);
    server.worldState.AddForm(
      std::make_unique<MpActor>(LocationalData(), FormCallbacks::DoNothing(),
                                0x13bbd),
      npcId, false, &savedNpc);
    npc = &server.worldState.GetFormAt<MpActor>(npcId);
    REQUIRE(npc->IsDead());
    REQUIRE_FALSE(npc->IsRespawning());
    REQUIRE_NOTHROW(npc->ValidateCampaignVisibilityChange());
    npc->SetInventory(Inventory().AddItem(0xf, 3));
    QuestScriptRuntime::ExecuteReferenceLoad(*guest, kScriptedReference,
                                             Scripts());
    server.worldState.Tick();
    storage->batches.clear();
  }

  void RunEvent(const char* name = "OnActivate")
  {
    auto source = guest->ToVarValue();
    QuestScriptRuntime::ExecuteReferenceEvent(*trigger, name, &source, 1,
                                              Scripts());
  }

  FunctionInfo& Activate()
  {
    for (const auto& script : extraScripts)
      if (script->source == "defaultSetStageTRIGScript")
        for (auto& function : script->objectTable[0].states[0].functions)
          if (function.name == "OnActivate")
            return function.function;
    throw std::runtime_error("Missing runtime integration handler");
  }

  void AddAliases(bool fail)
  {
    auto alias = std::make_shared<PexScript>();
    alias->source = "defaultsetstagealiasscript";
    Object object;
    object.NameIndex = alias->source;
    object.parentClassName = "ReferenceAlias";
    object.variables = { { "counter", "Int", 0, VarValue(0) },
                         { "sourceId", "Int", 0, VarValue(0) },
                         { "lastSource", "ObjectReference", 0,
                           VarValue::None() } };
    auto handler = InteractionHandler(false);
    if (fail)
      handler.code.instructions.insert(
        handler.code.instructions.end() - 1,
        { FunctionCode::kOp_CallMethod,
          { VarValue("UnsupportedWorldAliasEffect"), Id("self"), Id("temp"),
            VarValue(0) } });
    object.states.push_back(
      { "", { { "OnActivate", handler }, { "OnTriggerEnter", handler } } });
    alias->objectTable.push_back(object);
    extraScripts.push_back(alias);
    REQUIRE(
      QuestJournal::Apply(*owner, { { "quest", kQuest }, { "op", "start" } }));
    QuestJournal::Atomic(*owner, [&] {
      QuestVmState state(QuestJournal::ScriptState(*owner), {}, {});
      state.SetAliasBinding("4e50d:Skyrim.esm/alias:1", "6debb:Skyrim.esm");
      state.SetAliasBinding("4e50d:Skyrim.esm/alias:3", "14:Skyrim.esm");
      QuestJournal::SetScriptState(*owner, state.Save());
    });
    server.worldState.Tick();
    storage->batches.clear();
  }
};
}

TEST_CASE("Production quest VM publishes reference queries visibility rewards "
          "and matching running aliases together",
          "[Quest][QuestVM][CampaignRuntimeIntegration]")
{
  RuntimeWorldFixture f;
  f.AddAliases(false);
  const auto before = QuestJournal::ScriptState(*f.owner);
  int prepared = 0, published = 0;
  bool disabling = true;
  f.server.worldState.SetCampaignVisibilityCallbacks(
    [&](MpActor& owner) {
      REQUIRE(&owner == f.owner);
      REQUIRE(f.npc->IsDisabled() == !disabling);
      REQUIRE(owner.GetInventory().GetItemCount(0xf) == (disabling ? 5 : 7));
      REQUIRE(SavedReferenceCounter(owner) == (disabling ? 111 : 112));
      if (disabling) {
        REQUIRE(QuestJournal::ScriptState(owner) == before);
        REQUIRE(QuestJournal::Get(owner, kQuest).at("objectives").empty());
      } else {
        REQUIRE(QuestJournal::Get(
                  owner, kQuest)["objectives"]["10"]["displayed"] == true);
      }
      ++prepared;
    },
    [&](MpActor& owner, bool success) {
      REQUIRE(&owner == f.owner);
      REQUIRE(success);
      REQUIRE(prepared == published + 1);
      REQUIRE(f.npc->IsDisabled() == disabling);
      REQUIRE(owner.GetInventory().GetItemCount(0xf) == (disabling ? 7 : 9));
      REQUIRE(SavedReferenceCounter(owner) == (disabling ? 112 : 113));
      REQUIRE(QuestJournal::Get(
                owner, kQuest)["objectives"]["10"]["displayed"] == disabling);
      REQUIRE(
        QuestJournal::ScriptState(
          owner)["scripts"]
                ["4e50d:Skyrim.esm/alias:1/defaultsetstagealiasscript"]
                ["values"]["defaultsetstagealiasscript/counter"]["value"] ==
        1);
      ++published;
    });
  f.RunEvent();
  REQUIRE(prepared == 1);
  REQUIRE(published == 1);
  REQUIRE(f.guest->GetInventory().GetItemCount(0xf) == 0);
  REQUIRE(f.npc->GetInventory().GetItemCount(0xf) == 3);
  const auto saved = QuestJournal::ScriptState(*f.owner);
  const auto& values = saved.at("scripts").at(kReferenceState).at("values");
  for (const auto& [name, value] :
       std::vector<std::pair<std::string, int>>{ { "playerx", 1 },
                                                 { "playery", 2 },
                                                 { "playerz", 3 },
                                                 { "npcx", 4 },
                                                 { "npcy", 6 },
                                                 { "npcz", 15 } })
    REQUIRE(values.at("defaultsetstagetrigscript/" + name).at("value") ==
            value);
  REQUIRE(values.at("defaultsetstagetrigscript/playerdead").at("value") ==
          false);
  REQUIRE(values.at("defaultsetstagetrigscript/npcdead").at("value") == true);
  REQUIRE(values.at("defaultsetstagetrigscript/wasdisabled").at("value") ==
          false);
  REQUIRE(values.at("defaultsetstagetrigscript/nowdisabled").at("value") ==
          true);
  const auto aliasKey = "4e50d:Skyrim.esm/alias:1/defaultsetstagealiasscript";
  REQUIRE(saved["scripts"][aliasKey]["values"]
               ["defaultsetstagealiasscript/counter"]["value"] == 1);
  REQUIRE_FALSE(
    saved["scripts"]["4e50d:Skyrim.esm/alias:3/defaultsetstagealiasscript"]
         ["values"]
           .contains("defaultsetstagealiasscript/counter"));
  f.server.worldState.Tick();
  REQUIRE(f.storage->batches.size() == 1);
  const auto& batch = f.storage->batches.front();
  REQUIRE(batch.at(f.npc->GetIdx())->isDisabled);
  REQUIRE(batch.at(f.owner->GetIdx())->inv.GetItemCount(0xf) == 7);
  REQUIRE(batch.at(f.owner->GetIdx())
            ->dynamicFields.GetValueDump(QuestJournal::kProperty) ==
          f.owner->GetDynamicFields().GetValueDump(QuestJournal::kProperty));

  // A stopped quest's alias does not run, while the private reference still
  // enables its copy and restores an objective in the same production path.
  REQUIRE(
    QuestJournal::Apply(*f.owner, { { "quest", kQuest }, { "op", "stop" } }));
  disabling = false;
  f.RunEvent("OnTriggerEnter");
  REQUIRE(prepared == 2);
  REQUIRE(published == 2);
  const auto enabled = QuestJournal::ScriptState(*f.owner);
  REQUIRE(enabled["scripts"][aliasKey] == saved["scripts"][aliasKey]);
  REQUIRE(enabled["scripts"][kReferenceState]["values"]
                 ["defaultsetstagetrigscript/wasdisabled"]["value"] == true);
  REQUIRE(enabled["scripts"][kReferenceState]["values"]
                 ["defaultsetstagetrigscript/nowdisabled"]["value"] == false);
  f.server.worldState.Tick();
  REQUIRE(f.storage->batches.size() == 2);
  REQUIRE_FALSE(f.storage->batches.back().at(f.npc->GetIdx())->isDisabled);
  REQUIRE(
    f.storage->batches.back().at(f.owner->GetIdx())->inv.GetItemCount(0xf) ==
    9);
  REQUIRE_FALSE(f.server.worldState.LookupFormByIdNoLoad(0x1a677));
}

TEST_CASE("Production quest VM rolls back staged visibility journal rewards "
          "and alias state when a handler or publication barrier fails",
          "[Quest][QuestVM][CampaignRuntimeIntegration]")
{
  const std::string failure =
    GENERATE("reference", "alias", "barrier", "missing barrier");
  RuntimeWorldFixture f;
  if (failure == "reference")
    f.Activate().code.instructions.insert(
      f.Activate().code.instructions.end() - 1,
      { FunctionCode::kOp_CallMethod,
        { VarValue("UnsupportedWorldReferenceEffect"), Id("self"), Id("temp"),
          VarValue(0) } });
  f.AddAliases(failure == "alias");
  const auto before =
    f.owner->GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  const auto initialNpc = MpChangeForm::ToJson(f.npc->GetChangeForm());
  int prepared = 0, finished = 0;
  if (failure != "missing barrier")
    f.server.worldState.SetCampaignVisibilityCallbacks(
      [&](MpActor& owner) {
        REQUIRE(&owner == f.owner);
        REQUIRE_FALSE(f.npc->IsDisabled());
        REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
        REQUIRE(owner.GetDynamicFields().GetValueDump(
                  QuestJournal::kProperty) == before);
        ++prepared;
        if (failure == "barrier")
          throw std::runtime_error("Fixture rejected visibility publication");
      },
      [&](MpActor& owner, bool success) {
        REQUIRE(&owner == f.owner);
        REQUIRE_FALSE(success);
        REQUIRE_FALSE(f.npc->IsDisabled());
        REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
        REQUIRE(owner.GetDynamicFields().GetValueDump(
                  QuestJournal::kProperty) == before);
        ++finished;
      });
  const auto expected = failure == "reference"
    ? "UnsupportedWorldReferenceEffect"
    : failure == "alias"   ? "UnsupportedWorldAliasEffect"
    : failure == "barrier" ? "Fixture rejected visibility publication"
                           : "available projection barrier";
  REQUIRE_THROWS_WITH(f.RunEvent(),
                      Catch::Matchers::ContainsSubstring(expected));
  REQUIRE(f.owner->GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(MpChangeForm::ToJson(f.npc->GetChangeForm()) == initialNpc);
  REQUIRE(f.owner->GetInventory().GetItemCount(0xf) == 5);
  REQUIRE(f.guest->GetInventory().GetItemCount(0xf) == 0);
  REQUIRE(prepared == (failure == "barrier" ? 1 : 0));
  REQUIRE(finished == (failure == "barrier" ? 1 : 0));
  f.server.worldState.Tick();
  REQUIRE(f.storage->batches.empty());
}

namespace {
// One authored PEX override, generated with test_quest_dependencies.make_pex.
// It replaces only this test's reference script, not any owned game file:
//   OnInit: counter = 100; Game.GetPlayer().AddItem(Game.GetForm(15), 5, true)
//   OnLoad: counter = 101; self.Disable(false)
// The unused ::stage_var accepts the placed reference's owned stage property.
// Production Subscribe loads these bytes through the real Reader/storage path.
class NestedVisibilityLoadStorage : public BsaArchiveScriptStorage
{
public:
  NestedVisibilityLoadStorage()
    : BsaArchiveScriptStorage(
        (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
          .string()
          .c_str())
  {
  }
  int reads = 0;
  std::vector<uint8_t> GetScriptPex(const char* name) override
  {
    if (CIString(name) != CIString("defaultSetStageTRIGScript"))
      return BsaArchiveScriptStorage::GetScriptPex(name);
    ++reads;
    return {
      0xfa, 0x57, 0xc0, 0xde, 0x03, 0x02, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x0b, 0x66, 0x69, 0x78, 0x74, 0x75, 0x72,
      0x65, 0x2e, 0x70, 0x73, 0x63, 0x00, 0x00, 0x00, 0x00, 0x00, 0x15, 0x00,
      0x0f, 0x4f, 0x62, 0x6a, 0x65, 0x63, 0x74, 0x52, 0x65, 0x66, 0x65, 0x72,
      0x65, 0x6e, 0x63, 0x65, 0x00, 0x00, 0x00, 0x07, 0x63, 0x6f, 0x75, 0x6e,
      0x74, 0x65, 0x72, 0x00, 0x03, 0x49, 0x6e, 0x74, 0x00, 0x0b, 0x3a, 0x3a,
      0x73, 0x74, 0x61, 0x67, 0x65, 0x5f, 0x76, 0x61, 0x72, 0x00, 0x06, 0x4f,
      0x6e, 0x49, 0x6e, 0x69, 0x74, 0x00, 0x04, 0x47, 0x61, 0x6d, 0x65, 0x00,
      0x09, 0x47, 0x65, 0x74, 0x50, 0x6c, 0x61, 0x79, 0x65, 0x72, 0x00, 0x06,
      0x70, 0x6c, 0x61, 0x79, 0x65, 0x72, 0x00, 0x07, 0x47, 0x65, 0x74, 0x46,
      0x6f, 0x72, 0x6d, 0x00, 0x04, 0x67, 0x6f, 0x6c, 0x64, 0x00, 0x07, 0x41,
      0x64, 0x64, 0x49, 0x74, 0x65, 0x6d, 0x00, 0x04, 0x74, 0x65, 0x6d, 0x70,
      0x00, 0x04, 0x6e, 0x6f, 0x6e, 0x65, 0x00, 0x05, 0x41, 0x63, 0x74, 0x6f,
      0x72, 0x00, 0x04, 0x46, 0x6f, 0x72, 0x6d, 0x00, 0x04, 0x4e, 0x6f, 0x6e,
      0x65, 0x00, 0x06, 0x4f, 0x6e, 0x4c, 0x6f, 0x61, 0x64, 0x00, 0x07, 0x44,
      0x69, 0x73, 0x61, 0x62, 0x6c, 0x65, 0x00, 0x04, 0x73, 0x65, 0x6c, 0x66,
      0x00, 0x19, 0x64, 0x65, 0x66, 0x61, 0x75, 0x6c, 0x74, 0x53, 0x65, 0x74,
      0x53, 0x74, 0x61, 0x67, 0x65, 0x54, 0x52, 0x49, 0x47, 0x53, 0x63, 0x72,
      0x69, 0x70, 0x74, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x14, 0x00, 0x00,
      0x00, 0xc7, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
      0x00, 0x02, 0x00, 0x02, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x04, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
      0x00, 0x01, 0x00, 0x02, 0x00, 0x05, 0x00, 0x0d, 0x00, 0x01, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00, 0x08, 0x00, 0x0e, 0x00,
      0x0a, 0x00, 0x0f, 0x00, 0x0c, 0x00, 0x10, 0x00, 0x05, 0x0d, 0x01, 0x00,
      0x02, 0x03, 0x00, 0x00, 0x00, 0x64, 0x19, 0x02, 0x00, 0x06, 0x02, 0x00,
      0x07, 0x01, 0x00, 0x08, 0x03, 0x00, 0x00, 0x00, 0x00, 0x19, 0x02, 0x00,
      0x06, 0x02, 0x00, 0x09, 0x01, 0x00, 0x0a, 0x03, 0x00, 0x00, 0x00, 0x01,
      0x03, 0x00, 0x00, 0x00, 0x0f, 0x17, 0x02, 0x00, 0x0b, 0x01, 0x00, 0x08,
      0x01, 0x00, 0x0c, 0x03, 0x00, 0x00, 0x00, 0x03, 0x01, 0x00, 0x0a, 0x03,
      0x00, 0x00, 0x00, 0x05, 0x05, 0x01, 0x1a, 0x00, 0x00, 0x11, 0x00, 0x0d,
      0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00,
      0x08, 0x00, 0x0e, 0x00, 0x0a, 0x00, 0x0f, 0x00, 0x0c, 0x00, 0x10, 0x00,
      0x03, 0x0d, 0x01, 0x00, 0x02, 0x03, 0x00, 0x00, 0x00, 0x65, 0x17, 0x02,
      0x00, 0x12, 0x01, 0x00, 0x13, 0x01, 0x00, 0x0c, 0x03, 0x00, 0x00, 0x00,
      0x01, 0x05, 0x00, 0x1a, 0x00,
    };
  }
};
}

TEST_CASE("Fresh player subscription rejects nested OnLoad visibility after "
          "outer commit",
          "[Quest][ReferenceLifecycle][CampaignVisibility]["
          "CampaignRuntimeIntegration]")
{
  Fixture f;
  auto scripts = std::make_shared<NestedVisibilityLoadStorage>();
  f.server.worldState.AttachScriptStorage(scripts);
  auto storage = std::make_shared<RuntimeIntegrationStorage>();
  f.server.AttachSaveStorage(storage);
  auto& owner = f.Add(0xff002001);
  auto& guest = f.Add(0xff002002);
  owner.SetWorldInstance("campaign:" + std::to_string(owner.GetFormId()) +
                         ":fixture");
  guest.SetWorldInstance(owner.GetWorldInstance());
  owner.SetInventory(Inventory());
  guest.SetInventory(Inventory());
  auto& copy = BoundTrigger(f, owner);
  copy.Disable();
  // Bots with profileId=-1 never enter the first-subscription load path.
  owner.RegisterProfileId(42);
  guest.RegisterProfileId(43);
  for (Networking::UserId user = 0; user < 2; ++user) {
    DoConnect(f.server, user);
    f.server.SetUserActor(user,
                          user == 0 ? owner.GetFormId() : guest.GetFormId());
    f.server.serverState.userInfo[user]->gameplayBlocked = true;
    f.server.BeginPacketEpoch(user);
    f.server.serverState.userInfo[user]->gameplayBlocked = false;
  }
  REQUIRE_FALSE(QuestJournal::ReferenceInitialized(owner, kScriptedReference));
  REQUIRE(copy.IsDisabled());
  f.server.worldState.Tick();
  storage->batches.clear();

  SECTION(
    "The authored load program completes without a nested visibility change")
  {
    // Disable(false) is a no-op on the already-disabled copy. This proves the
    // real PEX, owned base scripts, property binding and OnInit reward work;
    // the failure section must not pass because storage or bytecode is
    // invalid.
    REQUIRE_NOTHROW(
      QuestScriptRuntime::ExecuteReferenceLoad(owner, kScriptedReference));
    REQUIRE(scripts->reads == 1);
    REQUIRE(SavedReferenceCounter(owner) == 101);
    REQUIRE(owner.GetInventory().GetItemCount(0xf) == 5);
    REQUIRE(QuestJournal::ReferenceInitialized(owner, kScriptedReference));
    REQUIRE(copy.IsDisabled());
  }
  SECTION(
    "An outer enable commits once and quarantines the failed nested load")
  {
    CampaignVisibilityBarrier::UserIds closed;
    int prepared = 0, finished = 0;
    bool synchronized = true;
    CampaignVisibilityBarrier barrier(
      f.server,
      [&](auto id, const auto& users) {
        REQUIRE(id == owner.GetFormId());
        REQUIRE(copy.IsDisabled());
        REQUIRE(owner.GetInventory().GetItemCount(0xf) == 0);
        REQUIRE(users == CampaignVisibilityBarrier::UserIds{ 0, 1 });
        for (auto user : users)
          f.server.BeginPacketEpoch(user);
        ++prepared;
        return true;
      },
      [&](auto, const auto& users, bool success) {
        REQUIRE(users == CampaignVisibilityBarrier::UserIds{ 0, 1 });
        synchronized = success;
        ++finished;
        return true;
      },
      [&](auto user) { closed.push_back(user); });
    f.server.worldState.SetCampaignVisibilityCallbacks(
      [&](auto& actor) { barrier.BeforeCommit(actor); },
      [&](auto& actor, bool success) { barrier.AfterCommit(actor, success); });
    REQUIRE_NOTHROW(QuestJournal::Atomic(guest, [&] {
      REQUIRE(QuestJournal::Apply(
        guest,
        { { "quest", kQuest }, { "op", "setStage" }, { "index", 10 } }));
      QuestJournal::EditInventory(
        guest, owner, [](auto& inventory) { inventory.AddItem(0xf, 7); });
      QuestJournal::SetReferenceDisabled(guest, copy, false);
    }));
    REQUIRE(scripts->reads >= 1);
    REQUIRE(prepared == 1);
    REQUIRE(finished == 1);
    REQUIRE_FALSE(synchronized);
    REQUIRE_FALSE(barrier.IsActive());
    REQUIRE(closed == CampaignVisibilityBarrier::UserIds{ 0, 1 });
    for (auto user : closed) {
      REQUIRE(f.server.serverState.userInfo[user]->gameplayBlocked);
      REQUIRE(f.server.serverState.userInfo[user]->campaignVisibilityFailed);
    }
    // The outer enable/stage/reward published; nested OnInit and OnLoad did
    // not persist their five gold, initialization marker, variables or
    // Disable.
    REQUIRE_FALSE(copy.IsDisabled());
    REQUIRE(owner.GetInventory().GetItemCount(0xf) == 7);
    REQUIRE(guest.GetInventory().GetItemCount(0xf) == 0);
    REQUIRE(QuestJournal::Get(owner, kQuest).at("stage") == 10);
    REQUIRE_FALSE(
      QuestJournal::ReferenceInitialized(owner, kScriptedReference));
    REQUIRE(QuestJournal::ScriptState(owner).empty());
    const auto committed = QuestJournal::Snapshot(owner);
    REQUIRE_FALSE(
      f.Run(guest)); // A committed stage is not replayed as rollback.
    REQUIRE(QuestJournal::Snapshot(owner) == committed);
    REQUIRE(owner.GetInventory().GetItemCount(0xf) == 7);
    REQUIRE(prepared == 1);
    f.server.worldState.Tick();
    REQUIRE(storage->batches.size() == 1);
    REQUIRE_FALSE(storage->batches[0].at(copy.GetIdx())->isDisabled);
    REQUIRE(storage->batches[0].at(owner.GetIdx())->inv.GetItemCount(0xf) ==
            7);
    f.server.worldState.SetCampaignVisibilityCallbacks({}, {});
  }
}

namespace {
constexpr uint32_t kRepeatQuest = 0x2aa57;
constexpr auto kRepeatScript = "2aa57:Skyrim.esm/boyhousefixture";
void EnableRuntimeQuest(MpActor& actor, uint32_t questId)
{
  const auto key =
    FormDesc::FromFormId(questId, actor.GetParent()->espmFiles).ToString();
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                            nlohmann::json::array({ key }).dump(), false,
                            false);
}
int RepeatCounter(MpActor& actor)
{
  return QuestJournal::ScriptState(actor)
    .at("scripts")
    .at(kRepeatScript)
    .at("values")
    .at("boyhousefixture/counter")
    .at("value")
    .get<int>();
}
}

TEST_CASE("Owned repeatable stages rerun in the host campaign without "
          "duplicating stage history",
          "[Quest][QuestVM][RepeatableStage]")
{
  Fixture f;
  auto& owner = f.Add(0xff008001);
  auto& guest = f.Add(0xff008002);
  EnableRuntimeQuest(owner, kRepeatQuest);
  const auto record = GetEspmLoader().GetBrowser().LookupById(kRepeatQuest);
  REQUIRE(espm::QuestLifecycleData::Read(record.rec,
                                        f.server.worldState.GetEspmCache())
            .flags & espm::QuestLifecycleData::AllowRepeatedStages);
  const auto phase =
    "campaign:" + std::to_string(owner.GetFormId()) + ":repeated";
  owner.SetWorldInstance(phase);
  guest.SetWorldInstance(phase);
  REQUIRE(f.Run(guest, 10, kRepeatQuest));
  REQUIRE(f.Run(guest, 20, kRepeatQuest));
  const auto revision = QuestJournal::Snapshot(owner).at("revision");
  REQUIRE(f.Run(guest, 10, kRepeatQuest));
  REQUIRE(RepeatCounter(owner) == 3);
  REQUIRE(QuestJournal::Snapshot(owner).at("revision") > revision);
  const auto progress = QuestJournal::Get(owner, kRepeatQuest);
  REQUIRE(progress.at("stages") == nlohmann::json::array({ 10, 20 }));
  REQUIRE(progress.at("stage") == 20);
  REQUIRE(progress.at("objectives").at("10").at("displayed") == true);
  guest.SetWorldInstance("");
  REQUIRE(QuestJournal::Get(guest, kRepeatQuest).at("stages").empty());
  REQUIRE(QuestJournal::ScriptState(guest).empty());
}

TEST_CASE("Repeated stages re-evaluate owned log conditions against current "
          "campaign variables",
          "[Quest][QuestVM][RepeatableStage][QuestVariableConditions]")
{
  Fixture f;
  constexpr uint32_t questId = 0x15d24;
  constexpr auto stateKey = "15d24:Skyrim.esm/boyhousefixture";
  auto& actor = f.Add(0xff008001);
  EnableRuntimeQuest(actor, questId);
  f.fixture->userFlagTable.push_back({ "Conditional", 4 });
  auto& object = f.fixture->objectTable[0];
  object.userFlags = 16;
  object.variables.push_back(
    { "::pTGRDUPlanted_var", "Bool", 16, VarValue(false) });
  auto first = f.Fragment(), second = first;
  first.code.instructions = {
    { FunctionCode::kOp_IAdd,
      { Id("counter"), Id("counter"), VarValue(1) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  second.code.instructions = first.code.instructions;
  second.code.instructions[0].args[2] = VarValue(10);
  object.states[0].functions = { { "First", first }, { "Second", second } };
  f.metadata.fragments = { { 20, 0, 1, "BoyhouseFixture", "First" },
                           { 20, 1, 1, "BoyhouseFixture", "Second" } };
  auto counter = [&] {
    return QuestJournal::ScriptState(actor)
      .at("scripts").at(stateKey).at("values")
      .at("boyhousefixture/counter").at("value").get<int>();
  };
  REQUIRE(f.Run(actor, 20, questId));
  REQUIRE(counter() == 1);
  // Simulate a later event changing the conditional quest variable. The next
  // visit must select the other original CTDA log, not reuse its first choice.
  auto state = QuestJournal::ScriptState(actor);
  state["scripts"][stateKey]["values"]
       ["boyhousefixture/::ptgrduplanted_var"]["value"] = true;
  QuestJournal::Atomic(actor, [&] {
    QuestJournal::SetScriptState(actor, state);
  });
  REQUIRE(f.Run(actor, 20, questId));
  REQUIRE(counter() == 11);
  REQUIRE(QuestJournal::Get(actor, questId).at("stages") ==
          nlohmann::json::array({ 20 }));
  const auto before = actor.GetDynamicFields().GetValueDump(
    QuestJournal::kProperty);
  object.states[0].functions[1].function.code.instructions.insert(
    object.states[0].functions[1].function.code.instructions.end() - 1,
    { FunctionCode::kOp_CallMethod,
      { VarValue("MissingInRepeatedBranch"), Id("self"), Id("temp"),
        VarValue(0) } });
  REQUIRE_THROWS_WITH(f.Run(actor, 20, questId),
                      Catch::Matchers::ContainsSubstring(
                        "MissingInRepeatedBranch"));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(counter() == 11);
}

TEST_CASE("Sequential nested repeat visits execute twice but active repeat "
          "cycles roll back",
          "[Quest][QuestVM][RepeatableStage]")
{
  Fixture f;
  auto& actor = f.Add(0xff008001);
  EnableRuntimeQuest(actor, kRepeatQuest);
  SECTION("sequential calls are separate visits")
  {
    auto caller = f.Fragment();
    const FunctionCode::Instruction call{
      FunctionCode::kOp_CallMethod,
      { VarValue("SetStage"), Id("self"), Id("temp"), VarValue(1),
        VarValue(20) }
    };
    caller.code.instructions = {
      call, call, { FunctionCode::kOp_Return, { VarValue::None() } }
    };
    f.fixture->objectTable[0].states[0].functions.push_back(
      { "CallTwice", caller });
    f.metadata.fragments[0].function = "CallTwice";
    REQUIRE(f.Run(actor, 10, kRepeatQuest));
    REQUIRE(RepeatCounter(actor) == 2);
    REQUIRE(f.Run(actor, 10, kRepeatQuest));
    REQUIRE(RepeatCounter(actor) == 4);
    REQUIRE(QuestJournal::Get(actor, kRepeatQuest).at("stages") ==
            nlohmann::json::array({ 10, 20 }));
  }
  SECTION("an active repeated stage needs asynchronous scheduling")
  {
    f.Fragment().code.instructions.insert(
      f.Fragment().code.instructions.end() - 1,
      { FunctionCode::kOp_CallMethod,
        { VarValue("SetStage"), Id("self"), Id("temp"), VarValue(1),
          VarValue(10) } });
    const auto before = QuestJournal::Snapshot(actor);
    REQUIRE_THROWS_WITH(
      f.Run(actor, 10, kRepeatQuest),
      Catch::Matchers::ContainsSubstring("requires scheduling"));
    REQUIRE(QuestJournal::Snapshot(actor) == before);
    REQUIRE(QuestJournal::ScriptState(actor).empty());
  }
}

TEST_CASE("Pure reward repeats advance revision and persist without changing "
          "VM variables while failed repeats roll back",
          "[Quest][QuestVM][RepeatableStage]")
{
  Fixture f;
  InventoryFragment(f);
  // Keep every script variable unchanged: the revision cannot rely on a
  // counter or on a changed serialized VM to record the repeated reward.
  f.Fragment().code.instructions.erase(
    f.Fragment().code.instructions.begin() + 3);
  auto storage = std::make_shared<RuntimeIntegrationStorage>();
  f.server.AttachSaveStorage(storage);
  auto& actor = f.Add(0xff008001);
  EnableRuntimeQuest(actor, kRepeatQuest);
  actor.SetInventory(Inventory().AddItem(0xf, 10));
  REQUIRE(f.Run(actor, 10, kRepeatQuest));
  const auto variables = QuestJournal::ScriptState(actor);
  const auto revision = QuestJournal::Snapshot(actor).at("revision");
  REQUIRE(f.Run(actor, 10, kRepeatQuest));
  REQUIRE(actor.GetInventory().GetItemCount(0xf) == 20);
  REQUIRE(QuestJournal::ScriptState(actor) == variables);
  REQUIRE(QuestJournal::Snapshot(actor).at("revision") > revision);
  f.server.worldState.Tick();
  REQUIRE(storage->batches.size() == 1);
  const auto& saved = storage->batches.back().at(actor.GetIdx());
  REQUIRE(saved.has_value());
  REQUIRE(saved->inv.GetItemCount(0xf) == 20);
  const auto before = actor.GetDynamicFields().GetValueDump(
    QuestJournal::kProperty);
  f.Fragment().code.instructions.insert(
    f.Fragment().code.instructions.end() - 1,
    { FunctionCode::kOp_CallMethod,
      { VarValue("MissingAfterRepeatedReward"), Id("self"), Id("temp"),
        VarValue(0) } });
  REQUIRE_THROWS_WITH(
    f.Run(actor, 10, kRepeatQuest),
    Catch::Matchers::ContainsSubstring("MissingAfterRepeatedReward"));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(actor.GetInventory().GetItemCount(0xf) == 20);
  f.server.worldState.Tick();
  REQUIRE(storage->batches.size() == 1);

  Fixture restarted;
  InventoryFragment(restarted);
  restarted.Fragment().code.instructions.erase(
    restarted.Fragment().code.instructions.begin() + 3);
  auto& restored = restarted.Add(actor.GetFormId());
  restored.ApplyChangeForm(*saved);
  REQUIRE(restarted.Run(restored, 10, kRepeatQuest));
  REQUIRE(restored.GetInventory().GetItemCount(0xf) == 25);
  REQUIRE(QuestJournal::ScriptState(restored) == variables);
  REQUIRE(QuestJournal::Get(restored, kRepeatQuest).at("stages") ==
          nlohmann::json::array({ 10 }));
}

TEST_CASE("Repeated stage execution cannot silently restart a stopped quest",
          "[Quest][QuestVM][RepeatableStage]")
{
  Fixture f;
  auto& actor = f.Add(0xff008001);
  EnableRuntimeQuest(actor, kRepeatQuest);
  REQUIRE(f.Run(actor, 10, kRepeatQuest));
  QuestJournal::Apply(actor, { { "quest", kRepeatQuest }, { "op", "stop" } });
  const auto before = actor.GetDynamicFields().GetValueDump(
    QuestJournal::kProperty);
  REQUIRE_THROWS(f.Run(actor, 10, kRepeatQuest));
  REQUIRE(actor.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
  REQUIRE(RepeatCounter(actor) == 1);
}

TEST_CASE("A stage without log items records visitation but returns false",
          "[Quest][QuestVM][QuestLifecycle]")
{
  Fixture f;
  constexpr uint32_t questId = 0x1075b1;
  auto& actor = f.Add(0xff008001);
  EnableRuntimeQuest(actor, questId);
  f.metadata.fragments.clear();
  const auto before = QuestJournal::Snapshot(actor).at("revision");
  REQUIRE_FALSE(f.Run(actor, 0, questId));
  REQUIRE(QuestJournal::Get(actor, questId).at("stages") ==
          nlohmann::json::array({ 0 }));
  REQUIRE(QuestJournal::Snapshot(actor).at("revision") > before);
  REQUIRE(QuestJournal::ScriptState(actor).empty());
  const auto saved = QuestJournal::Snapshot(actor);
  REQUIRE_FALSE(f.Run(actor, 0, questId));
  REQUIRE(QuestJournal::Snapshot(actor) == saved);
}

TEST_CASE("Duplicate authored stage indices cannot merge unrelated log lists",
          "[Quest][QuestVM][QuestLifecycle]")
{
  Fixture f;
  constexpr uint32_t questId = 0x786b9;
  auto& actor = f.Add(0xff008001);
  EnableRuntimeQuest(actor, questId);
  f.metadata.fragments = { { 0, 0, 1, "BoyhouseFixture", "Fragment" } };
  const auto before = QuestJournal::Snapshot(actor);
  REQUIRE_THROWS_WITH(
    f.Run(actor, 0, questId),
    Catch::Matchers::ContainsSubstring("Ambiguous duplicate quest stage"));
  REQUIRE(QuestJournal::Snapshot(actor) == before);
  REQUIRE(QuestJournal::ScriptState(actor).empty());
}

TEST_CASE("Completion log flags apply before fragment queries and roll back "
          "with a failing fragment",
          "[Quest][QuestVM][QuestLifecycle]")
{
  Fixture f;
  constexpr uint32_t questId = 0x10d9f4;
  const bool fail = GENERATE(false, true);
  auto& actor = f.Add(0xff008001);
  EnableRuntimeQuest(actor, questId);
  QuestJournal::Apply(
    actor, { { "quest", questId }, { "op", "setActive" }, { "value", true } });
  f.metadata.fragments = { { 100, 0, 1, "BoyhouseFixture", "Fragment" } };
  for (const auto* name : { "completedAtEntry", "activeAtEntry",
                            "runningAtEntry" })
    f.fixture->objectTable[0].variables.push_back(
      { name, "Bool", 0, VarValue(false) });
  f.Fragment().code.instructions = {
    { FunctionCode::kOp_CallMethod,
      { VarValue("IsCompleted"), Id("self"), Id("completedAtEntry"),
        VarValue(0) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("IsActive"), Id("self"), Id("activeAtEntry"), VarValue(0) } },
    { FunctionCode::kOp_CallMethod,
      { VarValue("IsRunning"), Id("self"), Id("runningAtEntry"), VarValue(0) } },
    { FunctionCode::kOp_Return, { VarValue::None() } }
  };
  if (fail)
    f.Fragment().code.instructions.insert(
      f.Fragment().code.instructions.end() - 1,
      { FunctionCode::kOp_CallMethod,
        { VarValue("MissingAfterCompletion"), Id("self"), Id("temp"),
          VarValue(0) } });
  const auto before = QuestJournal::Snapshot(actor);
  if (fail) {
    REQUIRE_THROWS(f.Run(actor, 100, questId));
    REQUIRE(QuestJournal::Snapshot(actor) == before);
    REQUIRE(QuestJournal::ScriptState(actor).empty());
  } else {
    REQUIRE(f.Run(actor, 100, questId));
    const auto variables = QuestJournal::ScriptState(actor)
                             .at("scripts")
                             .at("10d9f4:Skyrim.esm/boyhousefixture")
                             .at("values");
    for (const auto* name : { "completedatentry", "activeatentry",
                              "runningatentry" })
      REQUIRE(variables.at(std::string("boyhousefixture/") + name)
                .at("value") == true);
  }
}

TEST_CASE(
  "Quest startup probes exercise a fresh journal and always discard it",
  "[Quest][QuestStartupProbe][espm]")
{
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  const uint32_t actorId = 0xff006100;
  server.CreateActor(actorId, { 1, 2, 3 }, 0, 0x3c);
  auto& actor = server.worldState.GetFormAt<MpActor>(actorId);
  actor.SetWorldInstance("campaign:" + std::to_string(actorId) + ":startup");
  // Dragonborn's actual DLC2MH02PostQuest record marks stage zero for startup.
  const auto quest = FormDesc::FromString("208da:Dragonborn.esm")
                       .ToFormId(server.worldState.espmFiles);
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             "[\"208da:Dragonborn.esm\"]", false, false);
  const auto pristine = QuestJournal::Snapshot(actor);
  SECTION("original empty fragment stage is recorded inside both dry runs")
  {
    const auto first = QuestScriptRuntime::ProbeStartup(actor, quest, 0, {});
    REQUIRE(first.at("status") == "startup-exercised");
    REQUIRE(first.at("stages") == nlohmann::json::array({ 0 }));
    REQUIRE(first.at("blocker").is_null());
    REQUIRE(QuestJournal::Snapshot(actor) == pristine);
    REQUIRE(QuestScriptRuntime::ProbeStartup(actor, quest, 0, {}) == first);
  }
  SECTION("a scene reached after the stage still rolls the stage back")
  {
    const auto report = QuestScriptRuntime::ProbeStartup(actor, quest, 42, {});
    REQUIRE(report.at("status") == "blocked");
    REQUIRE(report.at("step") == "scenes");
    REQUIRE(report.at("blocker").at("code") == "scene.begin-on-quest-start");
    REQUIRE(report.at("stages") == nlohmann::json::array({ 0 }));
    REQUIRE(QuestJournal::Snapshot(actor) == pristine);
  }
  SECTION("an invalid actor or absent opt-in is a test setup failure")
  {
    actor.SetWorldInstance("");
    REQUIRE_THROWS(QuestScriptRuntime::ProbeStartup(actor, quest, 0, {}));
    actor.SetWorldInstance("campaign:" + std::to_string(actorId) + ":startup");
    actor.SetPropertyValueDump(QuestJournal::kEnabled, "[]", false, false);
    REQUIRE_THROWS(QuestScriptRuntime::ProbeStartup(actor, quest, 0, {}));
  }
}

TEST_CASE("A new-game SEQ probe remaps its original plugin word",
          "[Quest][QuestStartupProbe][NewGameSequence][espm]")
{
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  const uint32_t ownerId = 0xff006105;
  server.CreateActor(ownerId, { 1, 2, 3 }, 0, 0x3c);
  auto& owner = server.worldState.GetFormAt<MpActor>(ownerId);
  owner.SetWorldInstance("campaign:" + std::to_string(ownerId) + ":startup");

  // CreatureDialogueSeeker is word zero in the shipped Dragonborn.seq.
  const std::string key = "3d47c:Dragonborn.esm";
  const auto quest = FormDesc::FromString(key).ToFormId(server.worldState.espmFiles);
  owner.SetPropertyValueDump(QuestJournal::kEnabled,
                             nlohmann::json::array({ key }).dump(), false, false);
  const auto before = QuestJournal::Snapshot(owner);
  REQUIRE(QuestScriptRuntime::ProbeStartup(owner, quest, 0, {})
            .at("blocker").at("code") == "quest.start-game-enabled");
  QuestScriptRuntime::SequenceRegistration registration{ "Dragonborn.esm",
                                                         0x0203d47c };
  auto run = [&] {
    return QuestScriptRuntime::ProbeStartup(owner, quest, 0, {}, nullptr,
                                           &registration);
  };
  REQUIRE(run().at("status") == "startup-exercised");
  REQUIRE(QuestJournal::Snapshot(owner) == before);
  registration.plugin = "Dawnguard.esm";
  REQUIRE_THROWS(run());
  registration.plugin = "Dragonborn.esm";
  registration.rawId = 0x0403d47c;
  REQUIRE_THROWS(run());
  REQUIRE(QuestJournal::Snapshot(owner) == before);

  SECTION("Registered unique alias still requires authored reservation semantics")
  {
    constexpr uint32_t quest = 0xd9393; // FreeformCaravansA
    QuestScriptRuntime::SequenceRegistration reg{ "Skyrim.esm", quest };
    owner.SetPropertyValueDump(QuestJournal::kEnabled,
                               R"(["d9393:Skyrim.esm"])", false, false);
    const auto before = QuestJournal::Snapshot(owner);
    const auto result = QuestScriptRuntime::ProbeStartup(owner, quest, 0, {}, nullptr, &reg);
    REQUIRE(result.at("blocker").at("code") == "alias.reserve");
    REQUIRE_FALSE(result.at("blocker").contains("requiredReference"));
    REQUIRE(QuestJournal::Snapshot(owner) == before);
  }

  SECTION("Registered forced alias uses the owner's winning placed reference")
  {
    constexpr uint32_t quest = 0xd5602; // dunCragslaneQST, a single ALFR
    constexpr uint32_t original = 0xd55d1;
    QuestScriptRuntime::SequenceRegistration reg{ "Skyrim.esm", quest };
    owner.SetPropertyValueDump(QuestJournal::kEnabled,
                               R"(["d5602:Skyrim.esm"])", false, false);
    server.worldState.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
      (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa").string().c_str()));
    const auto scripts = QuestScriptRuntime::LoadScripts(server.worldState);
    const auto probe = [&] {
      return QuestScriptRuntime::ProbeStartup(owner, quest, 0, scripts, nullptr, &reg);
    };
    const auto before = QuestJournal::Snapshot(owner);
    const auto missing = probe();
    REQUIRE(missing.at("blocker").at("requiredReference") == original);
    const uint32_t otherId = ownerId + 1;
    server.CreateActor(otherId, { 1, 2, 3 }, 0, 0x3c);
    auto& other = server.worldState.GetFormAt<MpActor>(otherId);
    other.SetWorldInstance("campaign:" + std::to_string(otherId) + ":startup");
    CampaignReferenceFactory::Ensure(other, { original }, 1);
    REQUIRE(probe() == missing);
    CampaignReferenceFactory::Ensure(owner, { original }, 1);
    auto& copy = CampaignReferenceBinding::Resolve(owner, original);
    REQUIRE(&copy != &CampaignReferenceBinding::Resolve(other, original));
    const auto filled = probe();
    INFO(filled.dump());
    REQUIRE(filled.at("status") == "startup-exercised");
    copy.Disable();
    REQUIRE(probe().at("blocker").at("code") == "alias.fill.reference-state");
    REQUIRE(QuestJournal::Snapshot(owner) == before);
  }

  SECTION("A known unavailable optional reference leaves its slot empty")
  {
    constexpr uint32_t quest = 0x7d8fb; // dunYngvildQST
    constexpr uint32_t original = 0x37d81; // Warlock, optional
    QuestScriptRuntime::SequenceRegistration reg{ "Skyrim.esm", quest };
    owner.SetPropertyValueDump(QuestJournal::kEnabled,
                               R"(["7d8fb:Skyrim.esm"])", false, false);
    server.worldState.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
      (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa").string().c_str()));
    const auto scripts = QuestScriptRuntime::LoadScripts(server.worldState);
    const auto before = QuestJournal::Snapshot(owner);
    const auto probe = [&] {
      return QuestScriptRuntime::ProbeStartup(owner, quest, 0, scripts, nullptr, &reg);
    };
    REQUIRE(probe().at("blocker").at("requiredReference") == original);
    CampaignReferenceFactory::Ensure(owner, { original }, 1);
    CampaignReferenceBinding::Resolve(owner, original).Disable();
    const auto result = probe();
    INFO(result.dump());
    // The independent WizKey alias requires actual reference creation.
    REQUIRE(result.at("blocker").at("code") == "alias.fill.created-reference");
    REQUIRE(QuestJournal::Snapshot(owner) == before);
  }

  SECTION("Registered unique alias requires its authored NPC placement")
  {
    constexpr uint32_t quest = 0x02013768; // DLC1DialogueDexionLore
    constexpr uint32_t base = 0x020058b0;
    QuestScriptRuntime::SequenceRegistration reg{ "Dawnguard.esm", 0x02013768 };
    owner.SetPropertyValueDump(QuestJournal::kEnabled,
                               R"(["13768:Dawnguard.esm"])", false, false);
    server.worldState.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
      (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa").string().c_str()));
    const auto scripts = QuestScriptRuntime::LoadScripts(server.worldState);
    const auto probe = [&] {
      return QuestScriptRuntime::ProbeStartup(owner, quest, 0, scripts, nullptr, &reg);
    };
    const auto& refs = server.worldState.GetEspm().GetPlacedActorsByBase(base);
    REQUIRE(refs.size() == 1);
    const auto before = QuestJournal::Snapshot(owner);
    const auto missing = probe();
    INFO(missing.dump());
    REQUIRE(missing.at("blocker").at("requiredReference") == refs.front());
    CampaignReferenceFactory::Ensure(owner, { refs.front() }, 1);
    auto& copy = CampaignReferenceBinding::Resolve(owner, refs.front());
    REQUIRE(copy.GetBaseId() == base);
    copy.Disable(); // This original alias explicitly allows disabled targets.
    const auto filled = probe();
    INFO(filled.dump());
    REQUIRE(filled.at("status") == "startup-exercised");
    REQUIRE(QuestJournal::Snapshot(owner) == before);
  }

  SECTION("An original startup fragment reports the exact missing placed copy")
  {
    auto& world = server.worldState;
    world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
      (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa").string().c_str()));
    const uint32_t quest = 0x108059; // CompanionsBladeFragmentTracking
    const QuestScriptRuntime::SequenceRegistration registration{ "Skyrim.esm", quest };
    owner.SetPropertyValueDump(QuestJournal::kEnabled,
                               R"(["108059:Skyrim.esm"])", false, false);
    const auto before = QuestJournal::Snapshot(owner);
    const auto result = QuestScriptRuntime::ProbeStartup(
      owner, quest, 0, QuestScriptRuntime::LoadScripts(world), nullptr, &registration);
    INFO(result.dump());
    REQUIRE(result.at("blocker").at("code") == "reference.materialization");
    const auto original = result.at("blocker").at("requiredReference").get<uint32_t>();
    const auto winning = world.GetEspm().GetBrowser().LookupById(original);
    REQUIRE(winning.rec);
    REQUIRE_FALSE(winning.rec->IsDeleted());
    REQUIRE((winning.rec->GetType() == "REFR" || winning.rec->GetType() == "ACHR"));
    REQUIRE(QuestJournal::Snapshot(owner) == before);
  }
}

TEST_CASE("Explicit actor dialogue binds two NPCs and checks its winning route",
          "[Quest][QuestStartupProbe][ActorDialogue][espm]")
{
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  auto& world = server.worldState;
  const espm::StoryEventRouteIndex routes(world.GetEspm().GetBrowser());
  constexpr uint32_t cell = 0x1605e; // Bannered Mare
  constexpr uint32_t ownerId = 0xff006100;
  server.CreateActor(ownerId, { 0, 0, 0 }, 0, cell);
  auto& owner = world.GetFormAt<MpActor>(ownerId);
  const auto phase = "campaign:" + std::to_string(ownerId) + ":startup";
  owner.SetWorldInstance(phase);
  auto place = [&](uint32_t id, uint32_t base) -> MpActor& {
    world.AddForm(std::make_unique<MpActor>(
                    LocationalData{ { 0, 0, 0 }, { 0, 0, 0 },
                                    owner.GetCellOrWorld() },
                    FormCallbacks::DoNothing(), base),
                  id);
    auto& npc = world.GetFormAt<MpActor>(id);
    npc.SetWorldInstance(phase);
    return npc;
  };
  auto& hulda = place(ownerId + 1, 0x13ba3);
  auto& mikael = place(ownerId + 2, 0x1a670);
  const auto probe = [&](uint32_t quest, MpActor& first, MpActor& second) {
    const auto key = FormDesc::FromFormId(quest, world.espmFiles).ToString();
    owner.SetPropertyValueDump(QuestJournal::kEnabled,
                               nlohmann::json::array({ key }).dump(), false, false);
    const QuestScriptRuntime::ActorDialogue event{ first, second, routes };
    return QuestScriptRuntime::ProbeStartup(owner, quest, 0, {}, &event);
  };

  // DA11ConvoHogniLisbet requires a different current location.
  const uint32_t quest = 0xa71a9;
  const auto result = probe(quest, hulda, mikael);
  INFO(result.dump());
  REQUIRE(result.at("status") == "blocked");
  REQUIRE(result.at("blocker").at("code") == "story.conditions-false");
  REQUIRE(result.at("storyEvent").at("actor1") == hulda.GetFormId());
  REQUIRE(result.at("storyEvent").at("actor2") == mikael.GetFormId());
  REQUIRE(result.at("storyEvent").at("type") == "ADIA");
  REQUIRE(result.at("storyEvent").at("location") == 0x1f86d);
  REQUIRE(result.at("storyRoute").at("nodeIds") ==
          nlohmann::json::array({ 0x5b, 0x15fce, 0xa71ab }));
  REQUIRE(probe(quest, hulda, mikael) == result);
  const auto forced = QuestScriptRuntime::ProbeStartup(owner, quest, 0, {});
  REQUIRE(forced.at("blocker").at("code") == "story.event");
  REQUIRE_FALSE(forced.contains("storyEvent"));

  // An NPC spawned from a base has no authentic original editor location.
  const auto unknown = probe(0x55a6e, mikael, hulda);
  REQUIRE(unknown.at("blocker").at("code") == "story.condition-unsupported");
  REQUIRE(unknown.at("storyEvent").at("actor1") == mikael.GetFormId());
  REQUIRE(unknown.at("storyEvent").at("actor2") == hulda.GetFormId());

  // The same occurrence can be submitted without requesting or enabling a
  // quest. A target-specific probe must observe the very same ordered
  // traversal.
  const QuestScriptRuntime::ActorDialogue event{ hulda, mikael, routes };
  REQUIRE_FALSE(event.UniqueActorOriginal(owner, 0x13ba3, { 0x1a66e }));
  CampaignReferenceBinding::Bind(owner, 0x1a66e, hulda);
  CampaignReferenceBinding::Bind(owner, 0x1a671, mikael);
  REQUIRE(event.UniqueActorOriginal(owner, 0x13ba3, { 0x1a66e }) == 0x1a66e);
  REQUIRE(event.UniqueActorOriginal(owner, 0x1a670, { 0x1a671 }) == 0x1a671);
  REQUIRE_FALSE(event.UniqueActorOriginal(owner, 0x13ba3, {}));
  REQUIRE_FALSE(event.UniqueActorOriginal(owner, 0x13ba3, { 0x1a671 }));
  REQUIRE_FALSE(
    event.UniqueActorOriginal(owner, 0x13ba3, { 0x1a66e, 0x1a671 }));
  REQUIRE_FALSE(event.UniqueActorOriginal(mikael, 0x13ba3, { 0x1a66e }));
  REQUIRE_FALSE(event.UniqueActorOriginal(owner, 0x5eab5, { 0x5ea70 }));
  auto& duplicate = place(ownerId + 3, 0x13ba3);
  const QuestScriptRuntime::ActorDialogue ambiguous{ duplicate, hulda,
                                                     routes };
  REQUIRE_FALSE(ambiguous.UniqueActorOriginal(owner, 0x13ba3, { 0x1a66e }));
  REQUIRE_FALSE(world.LookupFormByIdNoLoad(0x1a66e));
  REQUIRE_FALSE(world.LookupFormByIdNoLoad(0x1a671));
  owner.SetPropertyValueDump(QuestJournal::kEnabled, "[]", false, false);
  const auto natural =
    QuestScriptRuntime::ProbeActorDialogueSelection(owner, event);
  const auto target = probe(0xa2bca, hulda, mikael); // Whiterun conversation
  INFO(natural.dump());
  INFO(target.dump());
  REQUIRE(target.at("storyEvent") == natural.at("storyEvent"));
  REQUIRE(target.at("storySelection") == natural.at("storySelection"));
  REQUIRE_FALSE(natural.at("storySelection").at("nodeIds").empty());
  REQUIRE(QuestScriptRuntime::ProbeActorDialogueSelection(owner, event) ==
          natural);

  const auto multi = probe(0x25eef, hulda, mikael); // Two Markarth inn entries
  INFO(multi.dump());
  REQUIRE(multi.at("storyRoute").at("candidateCount") == 2);
  REQUIRE(multi.at("blocker").at("code") == "story.conditions-false");
  REQUIRE_FALSE(multi.contains("storySelection"));

  REQUIRE_THROWS_AS(probe(quest, hulda, hulda), std::invalid_argument);
  REQUIRE_THROWS_AS(probe(quest, owner, hulda), std::invalid_argument);
  REQUIRE_THROWS_AS(probe(0x4e50d, hulda, mikael), std::invalid_argument);
  mikael.SetWorldInstance("campaign:333:startup");
  REQUIRE_THROWS_AS(
    QuestScriptRuntime::ProbeActorDialogueSelection(owner, event),
    std::invalid_argument);
  REQUIRE_THROWS_AS(probe(quest, hulda, mikael), std::invalid_argument);
  mikael.SetWorldInstance(phase);
  mikael.SetCellOrWorldObsolete(FormDesc::Tamriel());
  REQUIRE_THROWS_AS(probe(quest, hulda, mikael), std::invalid_argument);
  mikael.SetCellOrWorldObsolete(owner.GetCellOrWorld());
  mikael.Disable();
  REQUIRE_THROWS_AS(probe(quest, hulda, mikael), std::invalid_argument);
  for (auto* actor : { &owner, &hulda, &mikael })
    REQUIRE(actor->GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            "null");
}

TEST_CASE("Actor dialogue resolves an exterior occurrence from all three live positions",
          "[Quest][QuestStartupProbe][ActorDialogue][ExteriorDialogue][espm]")
{
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  auto& world = server.worldState;
  const espm::StoryEventRouteIndex routes(world.GetEspm().GetBrowser());
  constexpr uint32_t tamriel = 0x3c, west = 0x7171, east = 0x95a2;
  // These adjacent Tamriel grids (-33,1) and (-32,1) both have XLCN
  // 01925f. Comparing LCTN alone would admit dialogue across the boundary.
  constexpr float boundary = -32 * 4096;
  const NiPoint3 westPos{ boundary - 1, 4096, 250 };
  const NiPoint3 eastPos{ boundary, 4096, 300 };
  auto addOwner = [&](uint32_t id, int profile = -1) -> MpActor& {
    server.CreateActor(id, westPos, 0, tamriel, profile);
    auto& owner = world.GetFormAt<MpActor>(id);
    if (profile >= 0)
      QuestJournal::InitializeNewStory(owner, 0);
    owner.SetWorldInstance("campaign:" + std::to_string(id) + ":startup");
    return owner;
  };
  auto addNpc = [&](MpActor& owner, uint32_t original, uint32_t base,
                    uint32_t id) -> MpActor& {
    world.AddForm(std::make_unique<MpActor>(
                    LocationalData{ westPos, {}, FormDesc::Tamriel() },
                    FormCallbacks::DoNothing(), base), id);
    auto& actor = world.GetFormAt<MpActor>(id);
    actor.SetWorldInstance(owner.GetWorldInstance());
    CampaignReferenceBinding::Bind(owner, original, actor);
    return actor;
  };
  auto& owner = addOwner(0xff006200);
  auto& other = addOwner(0xff006210);
  auto& first = addNpc(owner, 0x1a66e, 0x13ba3, 0xff006201);
  auto& second = addNpc(owner, 0x1a671, 0x1a670, 0xff006202);
  auto& otherFirst = addNpc(other, 0x1a66e, 0x13ba3, 0xff006211);
  auto& otherSecond = addNpc(other, 0x1a671, 0x1a670, 0xff006212);
  const auto event = [&](MpActor& campaign, MpActor& a, MpActor& b) {
    const auto result = QuestScriptRuntime::ProbeActorDialogueSelection(
      campaign, { a, b, routes });
    return result.at("storyEvent");
  };
  REQUIRE(event(owner, first, second).at("location") == 0x1925f);
  REQUIRE(event(other, otherFirst, otherSecond).at("actor1") ==
          otherFirst.GetFormId());
  REQUIRE_THROWS_AS(event(owner, first, otherSecond), std::invalid_argument);
  REQUIRE(first.GetPos() == westPos);
  REQUIRE(second.GetPos() == westPos);
  REQUIRE(owner.GetPos() == westPos);

  SECTION("Trusted submission rejects a cross-owner copy or split grid before scheduling")
  {
    server.AttachSaveStorage(std::make_shared<RuntimeReceiptStorage>());
    auto& live = addOwner(0xff006220, 42);
    auto& liveFirst = addNpc(live, 0x1a66e, 0x13ba3, 0xff006221);
    auto& liveSecond = addNpc(live, 0x1a671, 0x1a670, 0xff006222);
    const espm::QuestStartSceneIndex scenes(world.GetEspm().GetBrowser());
    const auto submit = [&](MpActor& b) {
      return QuestScriptRuntime::StartActorDialogue(
        live, { liveFirst, b, routes }, scenes, {}, 1.0, {});
    };
    const auto before = QuestJournal::Snapshot(live);
    REQUIRE_THROWS_AS(submit(otherSecond), std::invalid_argument);
    liveFirst.SetPos(eastPos);
    REQUIRE_THROWS_WITH(submit(liveSecond),
      Catch::Matchers::ContainsSubstring("same interior or exterior grid CELL"));
    REQUIRE(QuestJournal::Snapshot(live) == before);
    REQUIRE(liveFirst.GetPos() == eastPos);
    REQUIRE(liveSecond.GetPos() == westPos);
  }
  SECTION("All representations of the same physical grid agree")
  {
    first.SetCellOrWorldObsolete(FormDesc::FromFormId(west, world.espmFiles));
    REQUIRE(event(owner, first, second).at("location") == 0x1925f);
    first.SetCellOrWorldObsolete(FormDesc::FromFormId(east, world.espmFiles));
    REQUIRE_THROWS_AS(event(owner, first, second), std::invalid_argument);
  }
  SECTION("An exact negative-coordinate boundary separates NPCs and owner")
  {
    first.SetPos(eastPos);
    REQUIRE_THROWS_AS(event(owner, first, second), std::invalid_argument);
    second.SetPos(eastPos);
    REQUIRE_THROWS_AS(event(owner, first, second), std::invalid_argument);
    owner.SetPos(eastPos);
    REQUIRE(event(owner, first, second).at("location") == 0x1925f);
    REQUIRE(event(other, otherFirst, otherSecond).at("location") == 0x1925f);
  }
  SECTION("Unassigned or missing grid cells do not inherit the world location")
  {
    for (const auto missing : { NiPoint3{ -34 * 4096, 4096, 0 },
                                NiPoint3{ 250 * 4096, 250 * 4096, 0 } }) {
      for (auto* participant : { &owner, &first, &second })
        participant->SetPos(missing);
      REQUIRE_THROWS_AS(event(owner, first, second), std::invalid_argument);
    }
  }
  SECTION("Distinct worldspaces and interior frames cannot share an event")
  {
    first.SetCellOrWorldObsolete(FormDesc::FromFormId(0x1691d, world.espmFiles));
    REQUIRE_THROWS_AS(event(owner, first, second), std::invalid_argument);
    first.SetCellOrWorldObsolete(FormDesc::FromFormId(0x1605e, world.espmFiles));
    REQUIRE_THROWS_AS(event(owner, first, second), std::invalid_argument);
    owner.SetCellOrWorldObsolete(first.GetCellOrWorld());
    second.SetCellOrWorldObsolete(first.GetCellOrWorld());
    REQUIRE(event(owner, first, second).at("location") == 0x1f86d);
  }
}

TEST_CASE(
  "Scene dialogue resolves restored roles in the running private campaign",
  "[Quest][QuestStartupProbe][CampaignSceneDialogue][espm]")
{
  Fixture f;
  auto& world = f.server.worldState;
  constexpr uint32_t ownerId = 0xff006200, quest = 0x17f32, scene = 0x17f33;
  auto& owner = f.Add(ownerId);
  const auto phase = "campaign:" + std::to_string(ownerId) + ":scene";
  owner.SetWorldInstance(phase);
  EnableRuntimeQuest(owner, quest);
  const auto plan = [&] {
    return QuestScriptRuntime::GetCampaignSceneDialoguePlan(owner, quest,
                                                            scene);
  };
  REQUIRE(plan().at("blocker").at("code") == "scene.quest-not-running");
  REQUIRE(
    QuestScriptRuntime::GetCampaignSceneDialoguePlan(owner, kQuest, scene)
      .at("blocker")
      .at("code") == "scene.quest-owner");
  QuestJournal::Apply(owner, { { "quest", quest }, { "op", "start" } });
  REQUIRE(plan().at("blocker").at("code") == "scene.speaker-binding");
  EnableRuntimeQuest(owner, kQuest);
  REQUIRE(plan().at("blocker").at("code") == "scene.quest-adapter");
  EnableRuntimeQuest(owner, quest);

  const auto saveRole = [&](uint32_t id, uint32_t original) {
    QuestJournal::Atomic(owner, [&] {
      QuestVmState state(QuestJournal::ScriptState(owner), {}, {});
      state.SetAliasBinding(
        "17f32:Skyrim.esm/alias:" + std::to_string(id),
        FormDesc::FromFormId(original, world.espmFiles).ToString());
      QuestJournal::SetScriptState(owner, state.Save());
    });
  };
  saveRole(1, 0x1a66e);
  saveRole(2, 0x1a671);
  REQUIRE(plan().at("blocker").at("code") == "scene.speaker-copy");
  auto place = [&](uint32_t id, uint32_t base, uint32_t original) {
    world.AddForm(std::make_unique<MpActor>(
                    LocationalData{ {}, {}, owner.GetCellOrWorld() },
                    FormCallbacks::DoNothing(), base),
                  id);
    auto& copy = world.GetFormAt<MpActor>(id);
    copy.SetWorldInstance(phase);
    CampaignReferenceBinding::Bind(owner, original, copy);
  };
  place(ownerId + 1, 0x13ba3, 0x1a66e);
  place(ownerId + 2, 0x1a670, 0x1a671);
  const auto journal =
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  const auto report = plan();
  INFO(report.dump());
  REQUIRE(report.at("blocker").is_null());
  const auto& lines = report.at("scenePlan").at("lines");
  REQUIRE(lines.size() == 6);
  const uint32_t topics[] = { 0x17f2b, 0x17f2a, 0x17f29,
                              0x17f28, 0x17f27, 0x17f1f };
  for (size_t i = 0; i < lines.size(); ++i) {
    const uint32_t role = 1 + i % 2;
    const nlohmann::json expected = { { "index", i + 1 },
                                      { "phase", i },
                                      { "speakerAliasId", role },
                                      { "speakerFormId",
                                        role == 1 ? 0x1a66e : 0x1a671 },
                                      { "speakerCopyId", ownerId + role },
                                      { "topicId", topics[i] } };
    REQUIRE(lines[i] == expected);
  }
  REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          journal);
  REQUIRE_FALSE(world.LookupFormByIdNoLoad(0x1a66e));
  REQUIRE_FALSE(world.LookupFormByIdNoLoad(0x1a671));
  saveRole(
    1, 0x1a671); // Wrong existing private NPC for this authored unique role.
  REQUIRE(plan().at("blocker").at("code") == "scene.speaker-binding");
  saveRole(1, 0x1a66e);
  world.GetFormAt<MpActor>(ownerId + 1).SetWorldInstance("");
  const auto absent = plan();
  REQUIRE(absent.at("scenePlan").is_null());
  REQUIRE(absent.at("blocker").at("code") == "scene.speaker-copy");
}

TEST_CASE("Directed scene plans bind authored phase looks to private actors",
          "[Quest][CampaignSceneDialogueV2][espm]")
{
  struct Role
  {
    uint32_t alias, base, original;
  };
  struct Sample
  {
    uint32_t quest, scene;
    std::vector<Role> roles;
  };
  const Sample samples[] = {
    { 0xe4d75, 0xe4d76, { { 2, 0x19bfe, 0x19e11 }, { 3, 0x19bff, 0x19e12 } } },
    { 0x17289, 0x1728a, { { 2, 0x13395, 0x198f1 }, { 3, 0x133a2, 0x198f2 } } },
    { 0x26017,
      0x26245,
      { { 6, 0x1339f, 0x19903 },
        { 7, 0x133b2, 0x19904 },
        { 9, 0x13397, 0x19905 } } },
  };
  const auto n = GENERATE(0, 1, 2);
  const auto& sample = samples[n];
  Fixture f;
  auto& world = f.server.worldState;
  constexpr uint32_t ownerId = 0xff006200;
  auto& owner = f.Add(ownerId);
  owner.SetWorldInstance("campaign:" + std::to_string(ownerId) + ":directed");
  EnableRuntimeQuest(owner, sample.quest);
  QuestJournal::Apply(owner, { { "quest", sample.quest }, { "op", "start" } });
  const auto v2 = [&] {
    return QuestScriptRuntime::GetCampaignSceneDialoguePlanV2(
      owner, sample.quest, sample.scene);
  };
  REQUIRE(v2().at("blocker").at("code") == "scene.speaker-binding");
  const auto questKey =
    FormDesc::FromFormId(sample.quest, world.espmFiles).ToString();
  QuestJournal::Atomic(owner, [&] {
    QuestVmState state(QuestJournal::ScriptState(owner), {}, {});
    for (const auto& role : sample.roles)
      state.SetAliasBinding(
        questKey + "/alias:" + std::to_string(role.alias),
        FormDesc::FromFormId(role.original, world.espmFiles).ToString());
    QuestJournal::SetScriptState(owner, state.Save());
  });
  for (const auto& role : sample.roles) {
    world.AddForm(std::make_unique<MpActor>(
                    LocationalData{ {}, {}, owner.GetCellOrWorld() },
                    FormCallbacks::DoNothing(), role.base),
                  ownerId + role.alias);
    auto& copy = world.GetFormAt<MpActor>(ownerId + role.alias);
    copy.SetWorldInstance(owner.GetWorldInstance());
    CampaignReferenceBinding::Bind(owner, role.original, copy);
  }
  const auto before =
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  REQUIRE(QuestScriptRuntime::GetCampaignSceneDialoguePlan(owner, sample.quest,
                                                           sample.scene)
            .at("scenePlan")
            .is_null());
  const auto report = v2();
  INFO(report.dump());
  if (n == 2) {
    // MarkarthKeepScene03 has two voices in phase 5.
    REQUIRE(report.at("blocker").at("code") == "scene.concurrent-dialogue");
    REQUIRE(report.at("scenePlan").is_null());
  } else {
    REQUIRE(report.at("blocker").is_null());
    const auto& result = report.at("scenePlan");
    REQUIRE(result.at("version") == 2);
    const auto& lines = result.at("lines");
    const bool face = n == 1;
    REQUIRE(lines.size() == (face ? 3 : 4));
    const auto& first = lines.at(0);
    REQUIRE(first.at("phase") == 0);
    REQUIRE(first.at("index") == (face ? 2 : 1));
    REQUIRE(first.at("speakerCopyId") == ownerId + 3);
    REQUIRE(first.at("topicId") == (face ? 0x17259 : 0xe4d3a));
    const auto& looks = first.at("looks");
    REQUIRE(looks.size() == 2);
    for (size_t i = 0; i < looks.size(); ++i) {
      const auto& source = sample.roles[1 - i];
      const auto& target = sample.roles[i];
      const nlohmann::json expected = {
        { "index", i ? (face ? 6 : 3) : (face ? 2 : 1) },
        { "actorAliasId", source.alias },
        { "actorFormId", source.original },
        { "actorCopyId", ownerId + source.alias },
        { "targetAliasId", target.alias },
        { "targetFormId", target.original },
        { "targetCopyId", ownerId + target.alias },
        { "faceTarget", face }
      };
      REQUIRE(looks.at(i) == expected);
    }
    for (size_t i = 1; i < lines.size(); ++i) {
      REQUIRE(lines.at(i).at("phase") == i);
      REQUIRE(lines.at(i).at("looks").empty());
    }
    // A party change can't silently redirect a silent listener to a shared
    // actor.
    world.GetFormAt<MpActor>(ownerId + 2).SetWorldInstance("");
    REQUIRE(v2().at("blocker").at("code") == "scene.speaker-copy");
    REQUIRE_FALSE(world.LookupFormByIdNoLoad(sample.roles[0].original));
  }
  REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          before);
}

TEST_CASE("Startup fragments report only declared operations on their actual "
          "engine receiver",
          "[Quest][QuestStartupProbe][espm]")
{
  struct Sample
  {
    const char *key, *blocker;
  };
  const Sample samples[] = {
    { "2b01:Dawnguard.esm", "native.objectreference.placeatme" },
    { "3332b:Dragonborn.esm", "native.cell.reset" },
    { "3bc0:Dawnguard.esm", "property.read.objectreference.x" },
    // GlobalVariable.Value now executes its original accessor. The next
    // fragment calls Stop on the same quest during its nested stage 200.
    { "fff50:Skyrim.esm", "quest.nested-lifecycle" },
  };
  const auto sample = samples[GENERATE(0, 1, 2, 3)];
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  auto& world = server.worldState;
  const auto quest =
    FormDesc::FromString(sample.key).ToFormId(world.espmFiles);
  server.CreateActor(0xff006100, { 1, 2, 3 }, 0, 0x3c);
  auto& actor = world.GetFormAt<MpActor>(0xff006100);
  actor.SetWorldInstance("campaign:" + std::to_string(actor.GetFormId()) +
                         ":startup");
  actor.SetPropertyValueDump(QuestJournal::kEnabled,
                             nlohmann::json::array({ sample.key }).dump(),
                             false, false);
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  const auto scripts = QuestScriptRuntime::LoadScripts(world);
  const auto before = QuestJournal::Snapshot(actor);
  const auto privateBefore = QuestJournal::ScriptState(actor);
  const auto probe = [&] {
    return QuestScriptRuntime::ProbeStartup(actor, quest, 0, scripts);
  };
  INFO(sample.key);
  const auto result = probe();
  INFO(result.dump());
  REQUIRE(result.at("status") == "blocked");
  REQUIRE(result.at("step") == "startup-stages");
  REQUIRE(result.at("blocker").at("code") == sample.blocker);
  REQUIRE(QuestJournal::Snapshot(actor) == before);
  REQUIRE(QuestJournal::ScriptState(actor) == privateBefore);

  // Corrupt only the in-memory PEX declaration used for the diagnostic. A
  // name/arity/access mismatch must stay an execution error, even when the
  // same original fragment previously reached a supported blocker category.
  if (std::string(sample.key) == "fff50:Skyrim.esm") {
    bool changed = false;
    for (const auto& lazy : scripts) {
      if (CIString(lazy.source.c_str()) != CIString("globalvariable"))
        continue;
      for (auto& prop : lazy.fn()->objectTable.at(0).properties) {
        if (CIString(prop.name.c_str()) == CIString("value")) {
          prop.flags &= ~Object::PropInfo::kFlags_Write;
          changed = true;
        }
      }
    }
    REQUIRE(changed);
    REQUIRE_THROWS_WITH(
      probe(),
      Catch::Matchers::ContainsSubstring("Unavailable Papyrus property"));
  } else if (std::string(sample.key) == "2b01:Dawnguard.esm") {
    bool changed = false;
    for (const auto& lazy : scripts) {
      if (CIString(lazy.source.c_str()) != CIString("objectreference"))
        continue;
      for (auto& state : lazy.fn()->objectTable.at(0).states)
        for (auto& fn : state.functions)
          if (CIString(fn.name.c_str()) == CIString("placeatme")) {
            fn.function.params.clear();
            changed = true;
          }
    }
    REQUIRE(changed);
    REQUIRE_THROWS_WITH(
      probe(), Catch::Matchers::ContainsSubstring("Method not found"));
  }
  REQUIRE(QuestJournal::Snapshot(actor) == before);
  REQUIRE(QuestJournal::ScriptState(actor) == privateBefore);
}

TEST_CASE("Campaign Debug user logs are bounded and scoped to each VM",
          "[CampaignUserLogs][QuestScriptRuntime]")
{
  std::ostringstream output;
  const auto sink = std::make_shared<spdlog::sinks::ostream_sink_mt>(output);
  const auto logger = std::make_shared<spdlog::logger>("campaign-test", sink);
  logger->set_pattern("%v");
  const std::vector<std::shared_ptr<PexScript>> scripts;
  VirtualMachine host(scripts), other(scripts), offline(scripts);
  for (auto* vm : { &host, &other, &offline })
    vm->SetStrictExecution(true);
  PapyrusDebug::RegisterCampaignUserLogs(host, 50, logger);
  PapyrusDebug::RegisterCampaignUserLogs(other, 100, logger);
  PapyrusDebug::RegisterCampaignUserLogs(offline, 150, nullptr);
  const auto call = [](VirtualMachine& vm, const char* name,
                       std::vector<VarValue> args) {
    return vm.CallStatic("Debug", name, args);
  };
  const VarValue name("CW"), upper("cw"), message("private diagnostic");
  REQUIRE_FALSE(static_cast<bool>(call(offline, "OpenUserLog", { name })));
  REQUIRE(static_cast<bool>(call(host, "OpenUserLog", { name })));
  REQUIRE_FALSE(static_cast<bool>(call(host, "OpenUserLog", { upper })));
  REQUIRE_FALSE(static_cast<bool>(call(other, "TraceUser", { name, message })));
  REQUIRE(static_cast<bool>(call(other, "OpenUserLog", { name })));
  REQUIRE(static_cast<bool>(call(host, "TraceUser", { upper, message, VarValue(1) })));
  REQUIRE(output.str().find("[campaign 50] [cw] private diagnostic") != std::string::npos);
  REQUIRE(call(host, "CloseUserLog", { upper }) == VarValue::None());
  REQUIRE_FALSE(static_cast<bool>(call(host, "TraceUser", { name, message })));
  REQUIRE(static_cast<bool>(call(other, "TraceUser", { name, message })));
  REQUIRE(output.str().find("[campaign 100] [cw] private diagnostic") != std::string::npos);
  const auto broken = std::make_shared<spdlog::sinks::callback_sink_mt>(
    [](const auto&) { throw std::runtime_error("diagnostic sink is offline"); });
  logger->sinks() = { broken };
  REQUIRE_FALSE(static_cast<bool>(call(other, "TraceUser", { name, message })));
  logger->sinks().push_back(sink);
  REQUIRE(static_cast<bool>(call(other, "TraceUser", { name, message })));
  REQUIRE(static_cast<bool>(call(host, "OpenUserLog", { name })));
  REQUIRE_FALSE(static_cast<bool>(call(host, "TraceUser",
                                      { name, VarValue(std::string(65537, 'z')) })));
  REQUIRE_FALSE(static_cast<bool>(call(host, "TraceUser", { name, message, VarValue(3) })));
  REQUIRE_THROWS(call(host, "OpenUserLog", { VarValue(1) }));
  for (size_t i = 1; i < 128; ++i)
    REQUIRE(static_cast<bool>(call(host, "TraceUser", { name, message })));
  REQUIRE_FALSE(static_cast<bool>(call(host, "TraceUser", { name, message })));
}

TEST_CASE(
  "The Dragonsreach ADIA start dispatches its original inherited Quest event",
  "[Quest][StoryDialogueDispatch][espm]")
{
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  server.AttachSaveStorage(std::make_shared<RuntimeReceiptStorage>());
  auto& world = server.worldState;
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  auto scripts = QuestScriptRuntime::LoadScripts(world);
  const espm::StoryEventRouteIndex routes(world.GetEspm().GetBrowser());
  const espm::QuestStartSceneIndex scenes(world.GetEspm().GetBrowser());
  constexpr uint32_t quest = 0xc6e33, alternate = 0xc06e5, id = 0xff009000,
                     cell = 0x165a3, location = 0x1f871;
  const std::string key = "c6e33:Skyrim.esm";
  auto& owner = world.GetFormAt<MpActor>(
    server.CreateActor(id, { 0, 0, 0 }, 0, cell, 9876));
  QuestJournal::InitializeNewStory(owner, 0);
  owner.SetWorldInstance("campaign:" + std::to_string(id) + ":dragonsreach");
  owner.SetPropertyValueDump(
    QuestJournal::kEnabled,
    nlohmann::json::array({ key, "c06e5:Skyrim.esm" }).dump(), false, false);
  // The other authored Hrongar/Proventus conversation is already running.
  // The real tree therefore admits this quest in either speaking order.
  REQUIRE(
    QuestJournal::Apply(owner, { { "quest", alternate }, { "op", "start" } }));
  REQUIRE(scenes.Find(quest) == 0);
  CampaignReferenceFactory::Ensure(owner, { 0x1a67d, 0x1a678 }, 1);
  const bool reversed = GENERATE(false, true);
  const uint32_t first = reversed ? 0x1a678 : 0x1a67d;
  const uint32_t second = reversed ? 0x1a67d : 0x1a678;
  const QuestScriptRuntime::ActorDialogue event{
    *CampaignReferenceBinding::Resolve(owner, first).AsActor(),
    *CampaignReferenceBinding::Resolve(owner, second).AsActor(), routes
  };
  const auto start = [&] {
    return QuestScriptRuntime::StartActorDialogue(owner, event, scenes,
                                                  scripts, 100, 0);
  };
  bool overridden = false, fault = false, competing = false,
       badSignature = false;
  SECTION("the original archived Quest implementation runs on the authored "
          "attachment")
  {
  }
  SECTION(
    "a single unopposed override receives all three private campaign handles")
  {
    overridden = true;
  }
  SECTION(
    "a missing operation after all three assignments rolls the event back")
  {
    overridden = fault = true;
  }
  SECTION("competing startup effects cannot claim a guessed dispatch order")
  {
    overridden = competing = true;
  }
  SECTION("an active handler with different argument types blocks startup")
  {
    overridden = badSignature = true;
  }
  if (overridden) {
    // Isolate a test override of the actual quest attachment. Preserve the
    // original masters, its base Quest script, party and all other scripts.
    auto found =
      std::find_if(scripts.begin(), scripts.end(), [](const auto& p) {
        return CIString(p.source.c_str()) ==
          CIString("WhiterunStableScene3Script");
      });
    REQUIRE(found != scripts.end());
    const auto saved = found->fn();
    auto& object = saved->objectTable.at(0);
    FunctionInfo fn;
    fn.valid = true;
    fn.returnType = "None";
    fn.params = { { "where", "Location" },
                  { "first", "ObjectReference" },
                  { "second", "ObjectReference" } };
    if (badSignature)
      fn.params[0].type = "Int";
    const auto capture = [&](const char* var, const char* type,
                             const char* param) {
      object.variables.push_back({ var, type, 0, VarValue::None() });
      fn.code.instructions.push_back(
        { FunctionCode::kOp_Assign, { Id(var), Id(param) } });
    };
    capture("seenwhere", "Location", "where");
    capture("seenfirst", "ObjectReference", "first");
    capture("seensecond", "ObjectReference", "second");
    if (fault) {
      fn.locals.push_back({ "unused", "None" });
      fn.code.instructions.push_back(
        { FunctionCode::kOp_CallMethod,
          { VarValue("MissingStoryOperation"), Id("self"), Id("unused"),
            VarValue(0) } });
    }
    fn.code.instructions.push_back(
      { FunctionCode::kOp_Return, { VarValue::None() } });
    auto empty =
      std::find_if(object.states.begin(), object.states.end(),
                   [](const auto& state) { return state.name.empty(); });
    REQUIRE(empty != object.states.end());
    empty->functions.push_back({ "OnStoryDialogue", fn });
    if (competing) {
      FunctionInfo init;
      init.valid = true;
      init.returnType = "None";
      empty->functions.push_back({ "OnInit", init });
    }
  }
  const auto before =
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
  if (badSignature || competing) {
    const auto blocked = start();
    INFO(blocked.result.dump());
    REQUIRE_FALSE(blocked.receipt);
    REQUIRE(
      blocked.result.at("blocker").at("code") ==
      (competing ? "story.on-dialogue-order" : "story.on-dialogue-signature"));
    REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            before);
    return;
  }
  if (fault) {
    REQUIRE_THROWS_WITH(
      start(), Catch::Matchers::ContainsSubstring("MissingStoryOperation"));
    REQUIRE(owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
            before);
    return;
  }
  const auto admitted = start();
  INFO(admitted.result.dump());
  REQUIRE(admitted.receipt);
  REQUIRE(admitted.result.at("status") == "submitted");
  REQUIRE(admitted.result.at("storySelection").at("questId") == quest);
  const auto delivery = admitted.result.at("storyDialogueDelivery");
  REQUIRE(delivery.at("location") == location);
  REQUIRE(delivery.at("actor1Original") == first);
  REQUIRE(delivery.at("actor2Original") == second);
  REQUIRE(delivery.at("handlers").size() == 1);
  const auto handler = delivery.at("handlers").at(0);
  REQUIRE(CIString(handler.at("attachment").get<std::string>().c_str()) ==
          CIString("WhiterunStableScene3Script"));
  REQUIRE(CIString(handler.at("implementation").get<std::string>().c_str()) ==
          CIString(overridden ? "WhiterunStableScene3Script" : "Quest"));
  REQUIRE(QuestJournal::Get(owner, quest).at("running") == true);
  REQUIRE(QuestJournal::Get(owner, alternate).at("running") == true);
  const auto vm = QuestJournal::ScriptState(owner);
  const auto values =
    vm.at("scripts").at(key + "/whiterunstablescene3script").at("values");
  if (overridden) {
    const auto check = [&](const std::string& suffix, uint32_t form) {
      REQUIRE(values.at("whiterunstablescene3script/" + suffix).at("value") ==
              FormDesc::FromFormId(form, world.espmFiles).ToString());
    };
    check("seenwhere", location);
    check("seenfirst", first);
    check("seensecond", second);
  }
}

TEST_CASE("An authenticated High Gate scroll pickup runs the original stage "
          "and objectives atomically",
          "[Quest][QuestPlayerActivation][espm]")
{
  constexpr uint32_t ownerId = 0xff006980, original = 0x457aa,
                     scrollBase = 0x457ab, quest = 0x443f4, cell = 0x2f83d;
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  const auto storage = std::make_shared<RuntimeIntegrationStorage>();
  server.AttachSaveStorage(storage);
  auto& world = server.worldState;
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  const auto& browser = world.GetEspm().GetBrowser();
  const auto record =
    espm::Convert<espm::REFR>(browser.LookupById(original).rec);
  REQUIRE(record);
  const auto at = record->GetData(world.GetEspmCache()).loc;
  REQUIRE(at);
  DoConnect(server, 0);
  server.CreateActor(ownerId, { at->pos[0], at->pos[1], at->pos[2] }, 0, cell);
  server.SetUserActor(0, ownerId);
  auto& owner = world.GetFormAt<MpActor>(ownerId);
  owner.SetWorldInstance("campaign:" + std::to_string(ownerId) + ":startup");
  owner.RegisterProfileId(42);
  CampaignReferenceFactory::Ensure(owner, { original }, 1);
  auto& copy = CampaignReferenceBinding::Resolve(owner, original);
  REQUIRE(copy.GetCellOrWorld() == owner.GetCellOrWorld());
  REQUIRE(copy.GetBaseId() == scrollBase);
  owner.ForceSubscriptionsUpdate();
  REQUIRE(copy.GetListeners().count(&owner));
  REQUIRE(QuestJournal::ReferenceInitialized(owner, original));
  auto activate = [&] {
    DoMessage(server, 0,
              nlohmann::json{ { "t", MsgType::Activate },
                              { "data",
                                { { "caster", 0x14 },
                                  { "target", copy.GetFormId() },
                                  { "isSecondActivation", false } } } });
  };
  const auto before = QuestJournal::Snapshot(owner);
  const auto inventory = owner.GetInventory();
  DoConnect(server, 1);
  const auto otherId = ownerId + 1;
  server.CreateActor(otherId, owner.GetPos(), 0, cell);
  server.SetUserActor(1, otherId);
  auto& other = world.GetFormAt<MpActor>(otherId);
  other.SetWorldInstance("campaign:" + std::to_string(otherId) + ":startup");
  other.RegisterProfileId(43);
  DoMessage(server, 1,
            nlohmann::json{ { "t", MsgType::Activate },
                            { "data",
                              { { "caster", 0x14 },
                                { "target", copy.GetFormId() },
                                { "isSecondActivation", false } } } });
  REQUIRE_FALSE(copy.IsHarvested());
  REQUIRE(other.GetInventory().GetItemCount(scrollBase) == 0);

  // The placed script cannot mutate a quest outside this campaign's roster.
  REQUIRE_THROWS(activate());
  REQUIRE(QuestJournal::Snapshot(owner) == before);
  REQUIRE(owner.GetInventory() == inventory);
  REQUIRE_FALSE(copy.IsDisabled());
  REQUIRE_FALSE(copy.IsHarvested());
  owner.SetPropertyValueDump(QuestJournal::kEnabled, R"(["443f4:Skyrim.esm"])",
                             false, false);
  REQUIRE_THROWS(activate());
  REQUIRE(QuestJournal::Snapshot(owner) == before);
  // Model an already-running campaign snapshot. The real placed scroll and
  // its shipped PEX supply all stage and objective mutations in this test.
  QuestJournal::Apply(owner, { { "quest", quest }, { "op", "start" } });
  owner.SetPos(copy.GetPos() + NiPoint3{ 600, 0, 0 });
  REQUIRE_THROWS_WITH(activate(), Catch::Matchers::ContainsSubstring("reach"));
  REQUIRE(owner.GetInventory() == inventory);
  REQUIRE_FALSE(copy.IsHarvested());
  owner.SetPos(copy.GetPos());
  REQUIRE_THROWS_WITH(activate(), Catch::Matchers::ContainsSubstring("projection barrier"));
  REQUIRE_FALSE(copy.IsHarvested());
  REQUIRE(owner.GetInventory() == inventory);
  REQUIRE(QuestJournal::Get(owner, quest).at("stages").empty());
  if (GENERATE(false,
               true)) { // Exercise both the solo and visited campaign paths.
    const std::string mode =
      GENERATE("accept", "revoked", "old epoch", "unbound", "already visited",
               "out of reach", "ordinary item");
    CAPTURE(mode);
    other.SetWorldInstance(owner.GetWorldInstance());
    other.SetPos(copy.GetPos());
    owner.SetPos(copy.GetPos() + NiPoint3{ 600, 0, 0 });
    REQUIRE(copy.GetListeners().count(&other));
    for (Networking::UserId user : { 0, 1 }) {
      server.serverState.userInfo[user]->gameplayBlocked = true;
      server.BeginPacketEpoch(user);
      server.serverState.userInfo[user]->gameplayBlocked = false;
    }
    const auto guestEpoch = server.GetPacketEpoch(1);
    // Restore a running quest fixture with the exact saved alias derived from
    // the winning host QUST. No simulated quest birth or stage-90 input.
    if (mode != "unbound") {
      const auto winning = browser.LookupById(quest);
      const auto aliases =
        espm::QuestAliasData::Read(winning.rec, world.GetEspmCache());
      const auto* scroll = aliases.Find(8);
      REQUIRE(scroll);
      REQUIRE(scroll->flags == 4);
      REQUIRE(scroll->Unsigned("ALFR"));
      const auto placed = winning.ToGlobalId(*scroll->Unsigned("ALFR"));
      REQUIRE(placed == original);
      QuestJournal::Atomic(owner, [&] {
        QuestVmState vm(QuestJournal::ScriptState(owner), {}, {});
        vm.SetAliasBinding(
          FormDesc::FromFormId(quest, world.espmFiles).ToString() + "/alias:8",
          FormDesc::FromFormId(placed, world.espmFiles).ToString());
        QuestJournal::SetScriptState(owner, vm.Save());
      });
    }
    constexpr uint32_t linenPile = 0x63e01; // Same ruin, ordinary MISC loot.
    if (mode == "ordinary item") {
      CampaignReferenceFactory::Ensure(owner, { linenPile }, 1);
      other.ForceSubscriptionsUpdate();
      REQUIRE(QuestJournal::ReferenceInitialized(owner, linenPile));
    }
    auto& target = mode == "ordinary item"
      ? CampaignReferenceBinding::Resolve(owner, linenPile)
      : copy;
    if (mode == "already visited")
      QuestJournal::Apply(
        owner, { { "quest", quest }, { "op", "setStage" }, { "index", 90 } });
    if (mode == "out of reach")
      other.SetPos(owner.GetPos());
    const auto guestJournal =
      other.GetDynamicFields().GetValueDump(QuestJournal::kProperty);
    const auto hostJournal = QuestJournal::Snapshot(owner);
    const auto guestInventory = other.GetInventory();
    bool visiting = true;
    bool published = false;
    auto bridge = std::make_shared<CampaignVisibilityBarrier>(
      server,
      [&](uint32_t, const auto& users) {
        for (auto user : users)
          server.BeginPacketEpoch(user);
        if (mode == "revoked")
          visiting = false;
        return true;
      },
      [&](uint32_t, const auto&, bool synchronized) {
        published = synchronized;
        return true;
      },
      [](Networking::UserId) {});
    world.SetCampaignVisibilityCallbacks(
      [bridge](auto& host) { bridge->BeforeCommit(host); },
      [bridge](auto& host, bool ok) { bridge->AfterCommit(host, ok); },
      [&](auto& visitor, auto& host) {
        REQUIRE(&visitor == &other);
        REQUIRE(&host == &owner);
        return bridge->CaptureGuestPickup(
          visitor, host, [&]() -> WorldState::GuestPickupCheck {
            if (mode == "old epoch") {
              server.serverState.userInfo[1]->gameplayBlocked = true;
              server.BeginPacketEpoch(1);
              server.serverState.userInfo[1]->gameplayBlocked = false;
            }
            return [&] { return visiting; };
          });
      });
    auto sendGuest = [&](const std::string& epoch) {
      ActivateMessage message;
      message.data.caster = 0x14;
      message.data.target = target.GetFormId();
      auto serializer = MessageSerializerFactory::CreateMessageSerializer();
      SLNet::BitStream inner, outer;
      serializer->Serialize(message, inner);
      CampaignFrameMessage frame;
      frame.epoch = epoch;
      frame.payload.assign(inner.GetData(),
                           inner.GetData() + inner.GetNumberOfBytesUsed());
      serializer->Serialize(frame, outer);
      PartOne::HandlePacket(&server, 1, Networking::PacketType::Message,
                            outer.GetData(), outer.GetNumberOfBytesUsed());
    };
    if (mode == "accept") {
      world.Tick();
      storage->batches.clear();
      sendGuest(guestEpoch);
      REQUIRE(published);
      auto progress = QuestJournal::Get(owner, quest);
      CHECK(progress["stages"] == nlohmann::json::array({ 90 }));
      CHECK(progress["objectives"]["20"]["completed"] == true);
      CHECK(progress["objectives"]["90"]["displayed"] == true);
      CHECK(copy.IsHarvested());
      CHECK(copy.IsDisabled());
      world.Tick();
      REQUIRE(storage->batches.size() == 1);
      const auto& saved = storage->batches.front();
      REQUIRE(saved.at(copy.GetIdx())->isHarvested);
      REQUIRE(saved.at(owner.GetIdx())->inv.GetItemCount(scrollBase) ==
              inventory.GetItemCount(scrollBase) + 1);
      REQUIRE(saved.at(owner.GetIdx())
                ->dynamicFields.GetValueDump(QuestJournal::kProperty) ==
              owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty));
      const auto after = QuestJournal::Snapshot(owner);
      sendGuest(guestEpoch);
      server.serverState.userInfo[1]->gameplayBlocked = false;
      sendGuest(server.GetPacketEpoch(1));
      CHECK(QuestJournal::Snapshot(owner) == after);
      CHECK(owner.GetInventory().GetItemCount(scrollBase) ==
            inventory.GetItemCount(scrollBase) + 1);
    } else {
      const std::map<std::string, std::string> errors{
        { "revoked", "Party pickup authority" },
        { "old epoch", "current party visit" },
        { "unbound", "No running bound quest object" },
        { "already visited", "did not advance" },
        { "out of reach", "reach" },
        { "ordinary item", "No running bound quest object" }
      };
      REQUIRE_THROWS_WITH(sendGuest(guestEpoch),
                          Catch::Matchers::ContainsSubstring(errors.at(mode)));
      CHECK_FALSE(target.IsHarvested());
      CHECK_FALSE(published);
      CHECK_FALSE(copy.IsHarvested());
      CHECK_FALSE(copy.IsDisabled());
      CHECK(QuestJournal::Snapshot(owner) == hostJournal);
      CHECK(owner.GetInventory() == inventory);
    }
    CHECK(other.GetDynamicFields().GetValueDump(QuestJournal::kProperty) ==
          guestJournal);
    CHECK(other.GetInventory() == guestInventory);
    return;
  }
  int prepared = 0, committed = 0;
  world.SetCampaignVisibilityCallbacks(
    [&](MpActor& participant) {
      REQUIRE(&participant == &owner);
      REQUIRE_FALSE(copy.IsDisabled());
      REQUIRE(owner.GetInventory() == inventory);
      ++prepared;
    },
    [&](MpActor& participant, bool synchronized) {
      REQUIRE(&participant == &owner);
      REQUIRE(synchronized);
      REQUIRE(copy.IsDisabled());
      REQUIRE(copy.IsHarvested());
      ++committed;
    });
  world.Tick();
  storage->batches.clear();
  activate();
  CHECK(prepared == 1);
  CHECK(committed == 1);
  const auto progress = QuestJournal::Get(owner, quest);
  INFO(progress.dump());
  CHECK(progress.at("stages") == nlohmann::json::array({ 90 }));
  CHECK(progress.at("objectives").at("20").at("completed") == true);
  CHECK(progress.at("objectives").at("90").at("displayed") == true);
  CHECK(owner.GetInventory().GetItemCount(scrollBase) ==
        inventory.GetItemCount(scrollBase) + 1);
  CHECK(copy.IsDisabled());
  CHECK(copy.IsHarvested());
  world.Tick();
  REQUIRE(storage->batches.size() == 1);
  const auto& batch = storage->batches.front();
  REQUIRE(batch.at(copy.GetIdx())->isDisabled);
  REQUIRE(batch.at(copy.GetIdx())->isHarvested);
  REQUIRE(batch.at(owner.GetIdx())->inv.GetItemCount(scrollBase) ==
          inventory.GetItemCount(scrollBase) + 1);
  REQUIRE(batch.at(owner.GetIdx())->dynamicFields.GetValueDump(
            QuestJournal::kProperty) ==
          owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty));
  const auto after = QuestJournal::Snapshot(owner);
  activate(); // Removed from the recipient's subscribed set.
  CHECK(QuestJournal::Snapshot(owner) == after);
  CHECK(owner.GetInventory().GetItemCount(scrollBase) ==
        inventory.GetItemCount(scrollBase) + 1);
}

TEST_CASE("Original activation-parent restriction survives private allocation",
          "[Quest][QuestPlayerActivation][espm]")
{
  constexpr uint32_t ownerId = 0xff006981, original = 0x9ad96, cell = 0x2a03a;
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  server.CreateActor(ownerId, { 1, 2, 3 }, 0, cell);
  auto& owner = server.worldState.GetFormAt<MpActor>(ownerId);
  owner.SetWorldInstance("campaign:" + std::to_string(ownerId) + ":startup");
  CampaignReferenceFactory::Ensure(owner, { original }, 1);
  auto& copy = CampaignReferenceBinding::Resolve(owner, original);
  REQUIRE_THROWS_WITH(copy.Activate(owner),
                      Catch::Matchers::ContainsSubstring(
                        "Only activation parents can activate this object"));
}

TEST_CASE("Bannered Mare migrates a legacy story without expiring its "
          "original cooldown",
          "[Quest][StoryClock][espm]")
{
  struct Storage : RuntimeIntegrationStorage
  {
    bool SupportsUpsertResults() const noexcept override { return true; }
    void UpsertWithResult(std::vector<std::optional<MpChangeForm>>&& forms,
                          const UpsertResultCallback& complete) override
    {
      Upsert(std::move(forms), [&] { complete(nullptr); });
    }
  };
  PartOne server;
  server.AttachEspm(&GetEspmLoader());
  server.AttachSaveStorage(std::make_shared<Storage>());
  auto& world = server.worldState;
  world.AttachScriptStorage(std::make_shared<BsaArchiveScriptStorage>(
    (std::filesystem::path(GetDataDir()) / "Skyrim - Misc.bsa")
      .string()
      .c_str()));
  auto scripts = QuestScriptRuntime::LoadScripts(world);
  const espm::StoryEventRouteIndex routes(world.GetEspm().GetBrowser());
  const espm::QuestStartSceneIndex scenes(world.GetEspm().GetBrowser());
  constexpr uint64_t initialUtc = 1800000000000, day = 24 * 3600000;
  uint64_t utc = initialUtc;
  world.GetQuestJobs().SetClock([&] { return QuestJobTime{ utc, 1 }; });
  constexpr uint32_t id = 0xff009000, quest = 0x17f32;
  auto& owner = world.GetFormAt<MpActor>(
    server.CreateActor(id, { 0, 0, 0 }, 0, 0x1605e, 9876));
  QuestJournal::InitializeNewStory(owner, 7);
  owner.SetWorldInstance("campaign:" + std::to_string(id) + ":inn");
  owner.SetPropertyValueDump(
    QuestJournal::kEnabled,
    nlohmann::json::array({ "17f32:Skyrim.esm" }).dump(), false, false);
  CampaignReferenceFactory::Ensure(owner, { 0x1a66e, 0x1a671 }, 1);
  const QuestScriptRuntime::ActorDialogue event{
    *CampaignReferenceBinding::Resolve(owner, 0x1a66e).AsActor(),
    *CampaignReferenceBinding::Resolve(owner, 0x1a671).AsActor(), routes
  };
  const auto start = [&](std::optional<double> hours, uint64_t observed,
                         uint64_t revision) {
    uint64_t journalRevision;
    QuestJournal::Story(owner, &journalRevision);
    CampaignStoryObservation capture{ observed, journalRevision };
    return QuestScriptRuntime::StartActorDialogue(owner, event, scenes,
                                                  scripts, hours, revision,
                                                  hours ? nullptr : &capture);
  };
  const auto saved = [&] { return QuestJournal::Story(owner); };
  REQUIRE(saved().at("clockUtcMs") == utc);
  REQUIRE(start(100, utc, 0).result.at("status") == "submitted");
  REQUIRE(QuestScriptRuntime::AcknowledgeStoryHandoff(owner, 1));
  // Restore the exact pre-clock journal representation. The previous explicit
  // 100 game hours have no known UTC epoch. Do not grant this month of
  // downtime.
  auto old = nlohmann::json::parse(
    owner.GetDynamicFields().GetValueDump(QuestJournal::kProperty));
  old.at("story").erase("clockUtcMs");
  owner.SetPropertyValueDump(QuestJournal::kProperty, old.dump(), false,
                             false);
  utc += day * 30;
  const auto preMigration =
    QuestScriptRuntime::CaptureActorDialogue(owner, event);
  const auto initialized = start({}, utc, 1);
  REQUIRE(initialized.receipt);
  REQUIRE(initialized.result.at("status") == "clock-initialized");
  const auto superseded = QuestScriptRuntime::StartActorDialogue(
    owner, event, scenes, scripts, {}, {}, &preMigration);
  REQUIRE(superseded.result.at("blocker").at("code") == "story.stale-event");
  const auto anchored = saved();
  REQUIRE(anchored.at("clockUtcMs") == utc);
  REQUIRE(anchored.at("schedule") == old.at("story").at("schedule"));

  const auto cannotStart = [&](uint64_t observed) {
    try {
      auto attempt = start({}, observed, 1);
      REQUIRE_FALSE(attempt.receipt);
      REQUIRE(attempt.result.at("status") == "blocked");
    } catch (const std::runtime_error& e) {
      REQUIRE(std::string(e.what()).find("adapter is not enabled") !=
              std::string::npos);
    }
    REQUIRE(saved() == anchored);
  };
  const auto observation = utc + day - 1;
  cannotStart(utc - day); // backward correction
  utc += day;             // delivery has crossed the 24-hour boundary
  cannotStart(observation);
  REQUIRE(start({}, utc, 0).result.at("blocker").at("code") ==
          "story.stale-event");
  REQUIRE(saved() == anchored);
  const auto repeat = start({}, utc, 1);
  REQUIRE(repeat.receipt);
  REQUIRE(repeat.result.at("storySelection").at("questId") == quest);
  REQUIRE(saved().at("schedule").at("gameHours") == 124);
  REQUIRE(saved().at("clockUtcMs") == utc);
  REQUIRE(start({}, utc, 1).result.at("blocker").at("code") ==
          "story.stale-event");
}

TEST_CASE("Running story time ignores wall corrections and resumes from UTC",
          "[Quest][StoryClock]")
{
  constexpr uint64_t day = 86400000, base = 1800000000000;
  QuestJobTime sample{ base, 1000 };
  PartOne first;
  auto& clock = first.worldState.GetQuestJobs();
  clock.SetClock([&] { return sample; });
  REQUIRE(clock.StoryUtcMilliseconds() == base);
  sample.unixMs -= day;
  sample.steadyMs += 60000;
  REQUIRE(clock.StoryUtcMilliseconds() == base + 60000);
  sample.unixMs += 3 * day;
  sample.steadyMs += 60000;
  REQUIRE(clock.StoryUtcMilliseconds() == base + 120000);
  PartOne second;
  auto& restored = second.worldState.GetQuestJobs();
  restored.SetClock([&] { return sample; });
  REQUIRE(restored.StoryUtcMilliseconds() == base + 2 * day);
}
