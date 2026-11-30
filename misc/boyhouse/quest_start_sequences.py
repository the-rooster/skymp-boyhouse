"""Inventory new-game registrations from the five owned masters and their original SEQ archive."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import struct

from quest_catalog import MASTERS, records
from quest_formats import bsa_members

ARCHIVE = "Skyrim - Misc.bsa"


def fingerprint(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return {"file": path.name, "sha256": h.hexdigest()}


def resolve(origins, raw):
    slot = raw >> 24
    return f"{origins[slot]}:{raw & 0xffffff:06X}" if raw and slot < len(origins) else None


def inventory(data_dir):
    mappings, quests = {}, {}
    for plugin in MASTERS:
        path = data_dir / plugin
        with path.open("rb") as stream:
            for tag, flags, raw, fields in records(stream, path.stat().st_size):
                if tag == b"TES4":
                    mappings[plugin] = [v.rstrip(b"\0").decode() for k, v in fields if k == b"MAST"] + [plugin]
                    continue
                key = resolve(mappings[plugin], raw)
                if not key:
                    raise ValueError(f"Invalid QUST FormID in {plugin}: {raw:08X}")
                data = dict(fields)
                flags_fields = [v for k, v in fields if k == b"DNAM"]
                if not flags & 0x20 and (len(flags_fields) != 1 or len(flags_fields[0]) != 12):
                    raise ValueError(f"Invalid QUST flags in {plugin}: {raw:08X}")
                flags_field = flags_fields[0] if flags_fields else b""
                quests[key] = {"id": key, "editorId": data.get(b"EDID", b"").rstrip(b"\0").decode(),
                               "winningPlugin": plugin, "deleted": bool(flags & 0x20),
                               "questFlags": int.from_bytes(flags_field[:2], "little"),
                               "hasStages": any(k == b"INDX" for k, _ in fields),
                               "hasObjectives": any(k == b"QOBJ" for k, _ in fields)}
    return mappings, quests


def classify(mappings, quests, sequences):
    entries, seen = [], set()
    for plugin in MASTERS:
        data = sequences[plugin]
        if len(data) % 4:
            raise ValueError(f"Truncated SEQ FormID in {plugin}")
        for ordinal, (raw,) in enumerate(struct.iter_unpack("<I", data)):
            key = resolve(mappings[plugin], raw)
            quest = quests.get(key)
            if not key:
                status = "unresolved-slot"
            elif not quest:
                status = "missing-winning-quest"
            elif quest["deleted"]:
                status = "deleted"
            elif not quest["questFlags"] & 1:
                status = "flag-cleared"
            elif key in seen:
                status = "duplicate-registration"
            else:
                status = "registered"
                seen.add(key)
            entries.append({"plugin": plugin, "ordinal": ordinal, "rawId": raw,
                            "id": key, "status": status, **(quest or {})})
    flag_only = [q for key, q in sorted(quests.items()) if key not in seen and
                 not q["deleted"] and q["questFlags"] & 1]
    return {"entries": entries, "flagOnly": flag_only, "counts": dict(Counter(e["status"] for e in entries))}


def catalog(data_dir):
    members = {Path(plugin).stem.lower() + ".seq": plugin for plugin in MASTERS}
    # Scope this inventory to the unmodified five-master registrations. A loose
    # override would make an original-archive result misleading.
    for directory in data_dir.iterdir():
        if directory.is_dir() and directory.name.lower() == "seq":
            if any(p.name.lower() in members for p in directory.iterdir()):
                raise ValueError("Original SEQ registrations are overridden by loose files")
    archive = data_dir / ARCHIVE
    seq = {members[name]: data for _, name, data in
           bsa_members(archive, lambda folder, name: folder == "seq" and name in members)}
    if set(seq) != set(MASTERS):
        raise ValueError("Incomplete original SEQ archive")
    mappings, quests = inventory(data_dir)
    return {"schemaVersion": 1, "sources": [fingerprint(data_dir / p) for p in (*MASTERS, ARCHIVE)],
            "sequences": [{"plugin": p, "words": len(seq[p]) // 4,
                           "sha256": hashlib.sha256(seq[p]).hexdigest()} for p in MASTERS],
            **classify(mappings, quests, seq)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(catalog(args.data_dir), ensure_ascii=True))
