"""Compare original new-game startup probes with the shipped SkyMP character.

This offline check handles the LE v9 template shipped in this repository.
Save layout follows savefile/SFReader.cpp. Quest change flags and stage
entries follow FallrimTools ChangeFlagConstantsQust and ChangeFormQust.
The template is an existing character. A later save can differ from birth.
"""
import argparse
import hashlib
import json
import struct
from collections import Counter
from pathlib import Path

from quest_formats import Cursor, inflate
from quest_start_sequences import resolve

TEMPLATE = (Path(__file__).resolve().parents[2] / "skyrim-platform/src/platform_se"
            / "skyrim_platform/assets/template.ess")


def stage_entries(payload, flags):
    cur = Cursor(payload)
    if flags & 1:
        raise ValueError("Unexpected form-header override in template quest")
    quest_flags = cur.number("H") if flags & 2 else None
    if flags & 4:
        cur.take(4)
    visited = []
    if flags & (1 << 31):
        first = cur.number("B")
        width_flag = first & 3
        if width_flag == 3:
            raise ValueError("Invalid stage count")
        count = int.from_bytes(bytes([first]) + cur.take((1 << width_flag) - 1), "little") >> 2
        if count > 65536:
            raise ValueError("Too many quest stages")
        for _ in range(count):
            stage, status = struct.unpack("<HB", cur.take(3))
            if status & 1:
                visited.append(stage)
    return {"flags": quest_flags, "hasRunData": bool(flags & (1 << 28)),
            "hasStageChanges": bool(flags & (1 << 31)), "visited": visited}


def template_quests(data):
    cur = Cursor(data)
    if cur.take(13) != b"TESV_SAVEGAME":
        raise ValueError("Expected a TESV save")
    header = cur.take(cur.number("I"))
    if len(header) < 12 or struct.unpack_from("<I", header)[0] != 9:
        raise ValueError("Expected the version 9 client template")
    width, height = struct.unpack_from("<II", header, len(header) - 8)
    cur.take(3 * width * height)
    cur.take(1)  # form version precedes the plugin block
    plugins = Cursor(cur.take(cur.number("I")))
    names = [plugins.string() for _ in range(plugins.number("B"))]
    plugins.end()
    table = struct.unpack("<10I", cur.take(40))
    id_offset, changes, after_changes = table[0], table[4], table[5]
    if not cur.pos <= changes <= after_changes <= id_offset <= len(data) - 4:
        raise ValueError("Invalid template location table")
    ids = Cursor(data[id_offset:])
    array = ids.take(4 * ids.number("I"))
    cur = Cursor(data[changes:after_changes])
    quests = {}
    for _ in range(table[9]):
        raw = int.from_bytes(cur.take(3), "big")
        flags, type_size, _ = struct.unpack("<IBB", cur.take(6))
        length_code = type_size >> 6
        if length_code == 3:
            raise ValueError("Invalid change form length encoding")
        fmt = ("B", "H", "I")[length_code]
        stored_size, unpacked_size = cur.number(fmt), cur.number(fmt)
        body = cur.take(stored_size)
        if type_size & 63 != 8:  # QUST
            continue
        kind, value = raw >> 22, raw & 0x3fffff
        if kind == 0 and value:
            if value * 4 > len(array):
                raise ValueError("Quest form ID index outside array")
            value = struct.unpack_from("<I", array, (value - 1) * 4)[0]
        elif kind != 1:
            continue
        key = resolve(names, value)
        if not key or key in quests:
            raise ValueError("Missing or duplicate template quest identity")
        quests[key] = stage_entries(inflate(body, unpacked_size) if unpacked_size else body, flags)
    cur.end()
    return quests


def compare(catalog, data):
    saved = template_quests(data)
    rows = []
    for row in catalog["quests"]:
        original = saved.get(row["id"])
        stages = row.get("stages", [])
        status = "absent"
        if original:
            if row["status"] != "started":
                status = "probe-blocked" if row["status"] == "blocked" else "probe-error"
            elif not original["hasRunData"]:
                status = "no-saved-runtime"
            elif sorted(stages) == sorted(original["visited"]):
                status = "same-stages"
            elif set(stages) <= set(original["visited"]):
                status = "additional-saved-stages"
            else:
                status = "different-stages"
        rows.append({"quest": row["id"], "editorId": row["editorId"], "probe": row["status"],
                     "probeStages": stages, "saved": original, "comparison": status})
    return {"schemaVersion": 1, "templateSha256": hashlib.sha256(data).hexdigest(),
            "templateQuests": len(saved), "summary": dict(Counter(r["comparison"] for r in rows)),
            "quests": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("startup_report", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = compare(json.loads(args.startup_report.read_text()), TEMPLATE.read_bytes())
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result["summary"]))


if __name__ == "__main__":
    main()
