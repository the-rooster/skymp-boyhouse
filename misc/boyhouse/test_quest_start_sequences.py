import struct
import unittest

from quest_start_sequences import MASTERS, classify


class SequenceRegistrationTests(unittest.TestCase):
    def test_follow_source_masters_preserve_order_and_report_unmatched_flags(self):
        base, update, _, hearth, dragon = MASTERS
        maps = {name: [base, update, name] for name in MASTERS}
        maps[base] = [base]
        sequences = dict.fromkeys(MASTERS, b"")
        sequences[base] = struct.pack("<III", 10, 7, 10)
        # A raw slot 1 in the original HearthFires file resolves to Update
        # in the current master header. A matching local ID cannot repair it.
        sequences[hearth] = struct.pack("<I", 0x0100002a)
        sequences[dragon] = struct.pack("<IIII", 0x02000005, 0xff000005, 11, 12)

        def quest(plugin, local, winner, flags=1, deleted=False):
            key = f"{plugin}:{local:06X}"
            return key, {"id": key, "winningPlugin": winner, "editorId": "Example",
                         "questFlags": flags, "deleted": deleted}

        quests = dict([quest(base, 10, update), quest(base, 7, base), quest(hearth, 42, hearth),
                       quest(dragon, 5, dragon), quest(base, 11, update, flags=0),
                       quest(base, 12, update, deleted=True)])
        result = classify(maps, quests, sequences)
        self.assertEqual([e["status"] for e in result["entries"]],
                         ["registered", "registered", "duplicate-registration", "missing-winning-quest",
                          "registered", "unresolved-slot", "flag-cleared", "deleted"])
        self.assertEqual([e["ordinal"] for e in result["entries"]], [0, 1, 2, 0, 0, 1, 2, 3])
        self.assertEqual(result["entries"][0]["winningPlugin"], update)
        self.assertEqual(result["entries"][3]["id"], "Update.esm:00002A")
        self.assertEqual(result["entries"][4]["id"], "Dragonborn.esm:000005")
        self.assertEqual([q["id"] for q in result["flagOnly"]], ["HearthFires.esm:00002A"])

    def test_truncated_word_rejects_file(self):
        sequences = dict.fromkeys(MASTERS, b"")
        sequences[MASTERS[-1]] = b"\x00"
        with self.assertRaisesRegex(ValueError, "Truncated SEQ"):
            classify({}, {}, sequences)


if __name__ == "__main__":
    unittest.main()
