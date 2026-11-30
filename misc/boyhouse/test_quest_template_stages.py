import unittest

from quest_template_stages import TEMPLATE, compare, template_quests


class ShippedTemplateTests(unittest.TestCase):
    def test_later_stages_stay_unvisited_in_a_running_original_quest(self):
        saved = template_quests(TEMPLATE.read_bytes())
        self.assertEqual(saved["Skyrim.esm:0E76E1"]["visited"], [])
        self.assertTrue(saved["Skyrim.esm:0E76E1"]["hasRunData"])
        self.assertFalse(saved["Skyrim.esm:0E76E1"]["hasStageChanges"])
        for quest, stages in [("053306", [10]), ("0E49E7", [10]),
                              ("0DBA41", [0]), ("043BAB", [0])]:
            self.assertEqual(saved["Skyrim.esm:" + quest]["visited"], stages)
        # The template loads Dragonborn before Dawnguard.
        self.assertTrue(saved["Dawnguard.esm:00697C"]["hasRunData"])
        self.assertTrue(saved["Dragonborn.esm:01BFE9"]["hasRunData"])

    def test_a_blocked_probe_cannot_match_by_having_no_stages(self):
        row = {"id": "Skyrim.esm:0E76E1", "editorId": "DialogueHighHrothgar",
               "status": "blocked", "stages": []}
        result = compare({"quests": [row]}, TEMPLATE.read_bytes())
        self.assertEqual(result["summary"], {"probe-blocked": 1})
