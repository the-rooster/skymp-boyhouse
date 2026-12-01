"""Derive the ordinary encounter allowlist from the winning HelgenKeep01 records."""
import argparse
import json
from pathlib import Path
import struct

from quest_catalog import MASTERS
from quest_formats import plugin_records

KEEP = 0x5DE24
MQ101 = 0x3372B
# Only soldiers authored to oppose this native entrance choice are eligible.
# The unqualified spiders occur on either route. Exclude the bear, torturer,
# followers, aliases, initially dead actors, unique bases and scripted traps.
BASE_BRANCH = {
    "MQ101StormcloakArcher": 1, "MQ101StormcloakArcher02": 1,
    "MQ101StormcloakPrisonerMale02": 1, "MQ101StormcloakPrisonerMaleNord": 1,
    "MQ101StormcloakPrisonerMaleNord02": 1, "MQ101StormcloakPrisonerFemale02": 1,
    "MQ101ImperialSoldier01": 2, "MQ101ImperialSoldier02": 2, "MQ101ImperialSoldier03": 2,
    "MQ101ImperialSoldier04": 2, "MQ101ImperialSoldierOfficerMale01": 2,
    "MQ101ImperialSoldierOfficerMale02": 2, "MQ101ImperialSoldierMelee02": 2,
    "MQ101FrostbiteSpider": 0,
}
DOORS = {"ImpDoorSingle01", "ImpJailDoor01", "ImpJailDoor02"}
u32 = lambda value: struct.unpack_from("<I", value)[0]


def catalog(data):
    refs, bases, aliases = {}, {}, set()
    detail = [b"ACHR", b"REFR", b"NPC_", b"DOOR"]
    for name in MASTERS:
        filename = data / name
        with filename.open("rb") as stream:
            for typ, flags, raw, fields, groups in plugin_records(stream, filename.stat().st_size, extra_types=detail):
                row = dict(fields)
                if typ == "TES4":
                    origins = [v.rstrip(b"\0").decode() for t, v in fields if t == b"MAST"] + [name]
                    indices = [MASTERS.index(origin) for origin in origins]
                    continue
                if typ not in {"QUST","ACHR","REFR","NPC_","DOOR"}:
                    continue
                def resolve(value):
                    return indices[value >> 24] << 24 | value & 0xffffff
                key = resolve(raw)
                if typ == "QUST" and key == MQ101:
                    aliases = {resolve(u32(v)) for t, v in fields if t == b"ALFR"}
                if typ in {"NPC_","DOOR"}:
                    bases.pop(key,None)
                    if not flags & 0x20 and b"VMAD" not in row:
                        edid = row.get(b"EDID",b"").rstrip(b"\0").decode()
                        acbs = u32(row[b"ACBS"]) if b"ACBS" in row else 0
                        if typ == "DOOR" and edid in DOORS:
                            bases[key] = ("open",0)
                        if typ == "NPC_" and edid in BASE_BRANCH and not acbs & (0x2 | 0x20 | 0x800):
                            bases[key] = ("death",BASE_BRANCH[edid])
                if typ in {"ACHR","REFR"}:
                    refs.pop(key,None)
                    cell = next((resolve(label) for group,label in groups if group == 6),0)
                    if cell != KEEP or flags & (0x20 | 0x200) or any(k in row for k in (b"VMAD",b"XTEL",b"XLOC",b"XESP")):
                        continue
                    # Some placed doors start open. Skip them: a transition is
                    # evidence of a party action only for an initially closed door.
                    if typ == "REFR" and flags & 0x80000000:
                        continue
                    if b"NAME" in row and b"DATA" in row:
                        refs[key] = (resolve(u32(row[b"NAME"])),[round(v) for v in struct.unpack_from("<fff",row[b"DATA"])])
    return [dict(ref=ref,base=base,kind=bases[base][0],branch=bases[base][1],pos=pos)
            for ref,(base,pos) in sorted(refs.items()) if base in bases and ref not in aliases]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("data",type=Path)
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    rows = catalog(args.data)
    if not rows or not all(any(r["kind"] == kind for r in rows) for kind in ("open","death")):
        raise ValueError("Missing ordinary Helgen encounter records")
    args.output.write_text("[\n" + ",\n".join("  " + json.dumps(row,separators=(",",":")) for row in rows) + "\n]\n",encoding="utf8")
