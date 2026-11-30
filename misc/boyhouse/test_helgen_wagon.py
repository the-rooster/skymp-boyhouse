import struct
import unittest

from helgen_wagon import WORLD, patrol_chain


def marker(*links, world=WORLD, base=0x34, flags=0):
    fields = [(b"NAME", struct.pack("<I", base)), (b"DATA", struct.pack("<6f", 1, 2, 3, 0, 0, 0))]
    fields.extend((b"XLKR", struct.pack("<II", keyword, target)) for keyword, target in links)
    return ("REFR", flags, fields, world, lambda raw: raw)


class PatrolTests(unittest.TestCase):
    def test_only_unkeyed_links_form_the_patrol(self):
        records = {1: marker((99, 3), (0, 2)), 2: marker((99, 3)), 3: marker()}
        self.assertEqual([1, 2], [row["original"] for row in patrol_chain(records, 1)])

    def test_cycle_or_ambiguous_target_fails(self):
        cases = [
            ({1: marker((0, 2)), 2: marker((0, 1))}, "cycle"),
            ({1: marker((0, 2), (0, 3))}, "Ambiguous"),
        ]
        for records, reason in cases:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                patrol_chain(records, 1)

    def test_missing_deleted_or_unrelated_placement_fails(self):
        for target in (None, marker(flags=0x20), marker(world=0x123), marker(base=0x124)):
            records = {1: marker((0, 2))}
            if target:
                records[2] = target
            with self.subTest(target=target), self.assertRaises(ValueError):
                patrol_chain(records, 1)
