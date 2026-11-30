import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

from quest_catalog import MASTERS
from scene_voice_timing import descriptor, duration_ms, generate
from test_quest_catalog import field, record
from test_quest_dependencies import group


def fuz(decoded_bytes=2002):
    # Two synthetic xWMA packets. Only container metadata is interpreted.
    def chunk(tag, body):
        return tag + struct.pack("<I", len(body)) + body + b"\0" * (len(body) % 2)
    fmt = struct.pack("<HHIIHHH", 0x161, 1, 44100, 4000, 2, 16, 0)
    body = (b"XWMA" + chunk(b"fmt ", fmt) + chunk(b"dpds", struct.pack("<II", 0, decoded_bytes)) +
            chunk(b"data", b"abcd"))
    return b"FUZE" + struct.pack("<II", 1, 3) + b"lip" + b"RIFF" + struct.pack("<I", len(body)) + body


def bsa(entries):
    folders = {}
    for folder, name, payload in entries:
        folders.setdefault(folder, []).append((name, payload))
    names = b"".join(name.encode() + b"\0" for entries in folders.values() for name, _ in entries)
    count = sum(map(len, folders.values()))
    folder_bytes = sum(len(folder) + 1 for folder in folders)
    start = 36 + len(folders) * 25 + folder_bytes + count * 16 + len(names)
    header = struct.pack("<4s8I", b"BSA\0", 105, 36, 3, len(folders), count, folder_bytes, len(names), 0)
    table = bytearray()
    blocks = bytearray()
    payloads = bytearray()
    for folder, members in folders.items():
        table += struct.pack("<QIIQ", 0, len(members), 0, 0)
        blocks += bytes([len(folder) + 1]) + folder.encode() + b"\0"
        for _, payload in members:
            blocks += struct.pack("<QII", 0, len(payload), start + len(payloads))
            payloads += payload
    return header + table + blocks + names + payloads


def info(raw, extra=b"", flags=0, numbers=(1,)):
    responses = b"".join(field(b"TRDT", bytes(12) + bytes([n]) + bytes(11)) for n in numbers)
    return record(b"INFO", raw, field(b"ENAM", bytes(4)) + responses + extra, flags)


def shared(raw, target, extra=b""):
    return info(raw, field(b"DNAM", struct.pack("<I", target)) + extra, numbers=())


def topic(raw, infos, count=1):
    return (record(b"DIAL", raw, field(b"SNAM", b"SCEN") + field(b"TIFC", struct.pack("<I", count))) +
            group(infos, 7, raw))


def scene(raw, *ids):
    action = lambda typ, data: field(b"ANAM", struct.pack("<H", typ)) + field(b"DATA", struct.pack("<I", data)) + field(b"ANAM", b"")
    return record(b"SCEN", raw, b"".join(action(0, topic) for topic in ids) + action(1, 0x999))


class VoiceTimingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)
        self.archive = self.data / "Skyrim - Voices_en0.bsa"
        for i, name in enumerate(MASTERS):
            (self.data / name).write_bytes(record(b"TES4", body=field(b"MAST", b"Skyrim.esm\0") if i else b""))
        self.append(MASTERS[0], topic(0x100, info(0x200) + info(0x201), 2) + scene(0x101, 0x190, 0x100))
        self.append(MASTERS[1], scene(0x101, 0x100, 0x100))
        self.append(MASTERS[2], topic(0x01000100, info(0x01000200)) + scene(0x01000101, 0x01000100))
        self.entries = [
            (r"sound\voice\skyrim.esm\voiceone", "quest_00000200_1.fuz", fuz(100)),
            (r"sound\voice\skyrim.esm\voicetwo", "quest_00000200_1.fuz", fuz(10000)),
            (r"sound\voice\skyrim.esm\voiceone", "quest_00000201_1.fuz", fuz(4000)),
            (r"sound\voice\dawnguard.esm\voiceone", "quest_00000200_1.fuz", fuz(2000)),
        ]
        self.archive.write_bytes(bsa(self.entries))

    def append(self, name, records):
        with (self.data / name).open("ab") as stream:
            stream.write(records)

    def test_bulk_winning_scene_actions_stable_dlc_ids_and_max_across_voices_and_infos(self):
        index, skipped = generate(self.data, [], True)
        self.assertEqual(skipped, {})
        self.assertEqual(index["topics"], {"100:Skyrim.esm": 114, "100:Dawnguard.esm": 23})
        self.assertEqual(index["language"], "en")
        self.assertEqual(index["sources"][-1], {"file": self.archive.name,
                         "sha256": hashlib.sha256(self.archive.read_bytes()).hexdigest()})
        self.assertEqual(len(index["sources"]), 6)

    def test_incomplete_children_shared_multi_override_or_missing_audio_skip_entire_topic(self):
        self.append(MASTERS[0], topic(0x300, info(0x301, field(b"DNAM", bytes(4)))) +
                    topic(0x310, info(0x311, field(b"TRDT", bytes(24)))) +
                    topic(0x320, info(0x321), 2) + topic(0x330, info(0x331, field(b"DNAM", bytes(4)))))
        self.append(MASTERS[1], group(info(0x301), 7, 0x300))
        self.archive.write_bytes(bsa(self.entries[:2] + self.entries[3:]))
        desired = ["100:Skyrim.esm", "300:Skyrim.esm", "310:Skyrim.esm", "330:Skyrim.esm", "320:Skyrim.esm"]
        index, skipped = generate(self.data, desired)
        self.assertFalse(index["topics"])
        self.assertEqual(set(skipped), set(desired))
        self.assertEqual(skipped[desired[0]], "missing-voice-resource")
        self.assertEqual(skipped[desired[-1]], "missing-or-inconsistent-topic-children")

    def test_corrupt_alternate_voice_cannot_be_ignored(self):
        self.archive.write_bytes(bsa(self.entries + [(r"sound\voice\skyrim.esm\voicethree",
                                                      "quest_00000201_1.fuz", b"bad")]))
        index, skipped = generate(self.data, ["100:Skyrim.esm"])
        self.assertFalse(index["topics"])
        self.assertEqual(skipped, {"100:Skyrim.esm": "unsupported-voice-resource"})

    def test_clean_dlc_shared_response_uses_provider_plugin_and_voice(self):
        self.append(MASTERS[2], topic(0x01000300, shared(0x01000301, 0x200)))
        index, skipped = generate(self.data, ["300:Dawnguard.esm"])
        self.assertEqual(index["topics"], {"300:Dawnguard.esm": 114})
        self.assertFalse(skipped)
        # A separate payload keyed to the wrapper leaves the winning asset ambiguous.
        self.archive.write_bytes(bsa(self.entries + [(r"sound\voice\dawnguard.esm\voiceone",
                                                      "quest_00000301_1.fuz", fuz())]))
        index, skipped = generate(self.data, ["300:Dawnguard.esm"])
        self.assertFalse(index["topics"])
        self.assertEqual(skipped["300:Dawnguard.esm"], "unsupported-voice-resource")

    def test_unknown_nested_cyclic_overridden_or_mixed_shared_data_stay_out(self):
        self.append(MASTERS[0], topic(0x310, shared(0x311, 0x200)) +
                    topic(0x320, shared(0x321, 0x311)) + topic(0x330, shared(0x331, 0x332)) +
                    topic(0x340, shared(0x341, 0x342) + shared(0x342, 0x341), 2) +
                    topic(0x350, shared(0x351, 0x200, field(b"NAM1", b"mixed"))) +
                    topic(0x360, shared(0x361, 0x201)) +
                    topic(0x370, shared(0x371, 0x200, field(b"DNAM", bytes(4)))) +
                    topic(0x380, shared(0x381, 0xff000200)))
        self.append(MASTERS[1], group(info(0x201), 7, 0x100))
        selected = [f"{n:x}:Skyrim.esm" for n in range(0x320, 0x390, 0x10)]
        index, skipped = generate(self.data, selected)
        self.assertFalse(index["topics"])
        self.assertEqual(skipped, dict.fromkeys(selected, "unsupported-info-response"))

    def test_sequence_report_keeps_authored_order_separate_voices_and_ineligible_clock(self):
        self.append(MASTERS[0], topic(0x410, info(0x411, numbers=(2, 1)) + shared(0x412, 0x201), 2))
        folder = r"sound\voice\skyrim.esm"
        entries = [(folder + "\\" + voice, f"q_00000411_{n}.fuz", fuz(size))
                   for voice, n, size in (("one", 1, 400), ("two", 2, 800), ("two", 1, 200), ("one", 2, 100))]
        self.archive.write_bytes(bsa(self.entries + entries))
        report = {}
        key = "410:Skyrim.esm"
        index, skipped = generate(self.data, [key], sequence_report=report)
        self.assertEqual(index["topics"], {})
        self.assertEqual(skipped[key], "unverified-inter-response-timing")
        self.assertEqual(report["sources"], index["sources"])
        self.assertNotIn("topics", report)
        direct, shared_variant = report["sequences"][key]
        self.assertEqual(direct["responseNumbers"], [2, 1])
        self.assertEqual(direct["voices"], {"one": {"clipMs": [2, 5], "sumOfClipMs": 7},
                                           "two": {"clipMs": [10, 3], "sumOfClipMs": 13}})
        self.assertEqual(shared_variant["assetInfo"], "201:Skyrim.esm")
        self.assertEqual(shared_variant["info"], "412:Skyrim.esm")
        self.assertEqual(generate(self.data, [key])[0]["topics"], {})
        cases = [(entries[:-1], "missing-voice-resource"),
                 (entries + [(folder + r"\one", "alt_00000411_1.fuz", fuz())], "unsupported-voice-resource"),
                 (entries + [(folder + r"\two", "alt_01000411_1.fuz", fuz())], "unsupported-voice-resource")]
        for alternatives, reason in cases:
            with self.subTest(reason=reason):
                self.archive.write_bytes(bsa(self.entries + alternatives))
                index, skipped = generate(self.data, [key], sequence_report=report)
                self.assertFalse(index["topics"])
                self.assertEqual(skipped[key], reason)
                self.assertFalse(report["sequences"])

    def test_duplicate_prefix_on_single_clip_preserves_longest_measured_variant(self):
        self.archive.write_bytes(bsa(self.entries + [(r"sound\voice\skyrim.esm\voiceone", "alt_00000200_1.fuz",
                                                      fuz(20000))]))
        index, skipped = generate(self.data, ["100:Skyrim.esm"])
        self.assertEqual(index["topics"], {"100:Skyrim.esm": 227})
        self.assertFalse(skipped)

    def test_reject_unknown_xwma_formats_counts_and_truncation(self):
        v = fuz(2)
        self.assertEqual(duration_ms(v), 1)
        for bad in (b"", v[:-1], v.replace(b"XWMA", b"WAVE"), v.replace(b"dpds", b"junk"), fuz(1), fuz(0)):
            with self.assertRaises(ValueError):
                duration_ms(bad)

    def test_cli_combines_topic_file_and_repeated_topics(self):
        file = self.data / "selected.txt"
        file.write_text("000100:skyrim.esm\n")
        output = self.data / "index.json"
        cmd = [sys.executable, str(Path(__file__).with_name("scene_voice_timing.py")),
               "--data-dir", str(self.data), "--output", str(output), "--topic-file", str(file),
               "--topic", "100:Dawnguard.esm", "--topic", "100:dawnguard.esm"]
        subprocess.run(cmd, check=True, capture_output=True)
        self.assertEqual(json.loads(output.read_text())["topics"], {"100:Skyrim.esm": 114, "100:Dawnguard.esm": 23})
        sequences = self.data / "sequences.json"
        subprocess.run(cmd + ["--response-sequences", str(sequences)], check=True, capture_output=True)
        self.assertEqual(json.loads(sequences.read_text())["sequences"], {})
        self.assertNotIn("topics", json.loads(sequences.read_text()))
        before = output.read_bytes()
        collision = subprocess.run(cmd + ["--response-sequences", str(output)], capture_output=True)
        self.assertNotEqual(collision.returncode, 0)
        self.assertEqual(before, output.read_bytes())
        self.assertRaises(ValueError, descriptor, "../bad")
