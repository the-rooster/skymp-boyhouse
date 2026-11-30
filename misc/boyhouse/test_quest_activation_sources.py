import unittest

from quest_activation_sources import bind, direct_calls


class ActivationSourceTests(unittest.TestCase):
    def test_state_and_quest_binding(self):
        handler = {"name": "onactivate", "state": "waiting",
                   "calls": [{"instruction": 8, "operands": [(1, "setstage"), (1, "q")],
                              "stageArgument": (1, "i")}]}
        obj = {"properties": {"quest": {"backing": "q"}, "stage": {"backing": "i"}},
               "functions": [handler]}
        calls = list(direct_calls(obj))
        script = {"name": "example", "properties": [
            {"name": "Quest", "type": 1, "references": [{"alias": 65535, "form": 0x01000042}]},
            {"name": "Stage", "type": 3, "integer": 90}]}
        result, = bind(script, calls, [0, 4])
        self.assertEqual((result["questId"], result["stage"], result["state"]),
                         (0x04000042, 90, "waiting"))
        script["properties"][0]["references"][0]["alias"] = 2
        self.assertFalse(list(bind(script, calls, [0, 4])))
        handler["name"] = "onread"
        self.assertFalse(list(direct_calls(obj)))

    def test_computed_stage_and_unknown_receiver(self):
        obj = {"properties": {"quest": {"backing": "q"}},
               "functions": [{"name": "onactivate", "state": "", "calls": [
                   {"instruction": 1, "operands": [(1, "setstage"), (1, "q")],
                    "stageArgument": (1, "temporary")},
                   {"instruction": 2, "operands": [(1, "setstage"), (1, "other")],
                    "stageArgument": (3, 90)}]}]}
        self.assertFalse(list(direct_calls(obj)))
