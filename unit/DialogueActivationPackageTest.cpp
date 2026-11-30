#include "libespm/DialogueActivationPackage.h"
#include "libespm/Loader.h"
#include <catch2/catch_test_macros.hpp>

extern espm::Loader& GetEspmLoader();

TEST_CASE(
  "Original Taking Care of Business package activates its authored NPC",
  "[DialogueActivationPackage]")
{
  const auto& loader = GetEspmLoader();
  const auto rows = espm::ReadQuestDialogueActivationPackages(loader, 0x1f326);
  REQUIRE(rows.size() == 1);
  const auto& row = rows.front();
  CHECK(row.aliasId == 12);     // TG01.DrifaAlias
  CHECK(row.packageIndex == 1); // second in the alias's ordered ALPC stack
  CHECK(row.packageId == 0x13699);
  CHECK(row.templateId == 0x1ce0f);
  CHECK(row.targetReference == 0x19dd0);
  CHECK(row.actorReference == 0x19dcf); // Drifa, ordered before Bersi
  const auto& browser = loader.GetBrowser();
  CHECK(espm::Loader::GetReferenceBase(browser.LookupById(row.actorReference),
                                       browser.GetCache()) == 0x13354);
  CHECK(row.lookAtTarget);
  CHECK(row.talkFromSelfRadius == 150);
  CHECK(row.conditionCount == 2);
  CHECK(row.hasPackageVmad);
}

TEST_CASE(
  "A quest with NPC dialogue does not imply a DialogueActivate package",
  "[DialogueActivationPackage]")
{
  const auto& loader = GetEspmLoader();
  CHECK(espm::ReadQuestDialogueActivationPackages(loader, 0x3372b).empty());
  // DialogueFollower owns a Say-to-player package. Its procedure never
  // becomes an actor-to-actor DialogueActivate.
  CHECK(espm::ReadQuestDialogueActivationPackages(loader, 0x750ba).empty());
  CHECK_THROWS(espm::ReadQuestDialogueActivationPackages(loader, 0x13699));
}

TEST_CASE(
  "Enumerate authored dialogue activation packages in the five masters",
  "[.][DialogueActivationPackageCorpus]")
{
  const auto& loader = GetEspmLoader();
  const auto& browser = loader.GetBrowser();
  std::vector<std::pair<uint32_t, uint32_t>> packages;
  size_t count = 0;
  for (const auto& record : browser.GetDistinctRecordsByType("QUST")) {
    if (record.rec->IsDeleted())
      continue;
    const auto id = record.ToGlobalId(record.rec->GetId());
    CAPTURE(id);
    ++count;
    for (const auto& row :
         espm::ReadQuestDialogueActivationPackages(loader, id))
      packages.emplace_back(id, row.packageId);
  }
  CHECK(count >= 2000);
  const std::vector<std::pair<uint32_t, uint32_t>> expected{ { 0x1f326,
                                                               0x13699 } };
  CHECK(packages == expected);
}
