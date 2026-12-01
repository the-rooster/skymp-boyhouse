"""Derive the ordinary encounter allowlist from the winning HelgenKeep01 records."""
import argparse
import json
from pathlib import Path
import struct

from quest_catalog import MASTERS
from quest_formats import plugin_records, vmad
from helgen_wagon import aliases, one, require, scene_actions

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


# These four actor aliases are created by MQ101. The same originally hostile
# role has a different FF reference in each installation and each New Game.
FIGHT_ROLES = (
    (1,152,"TrophyRoomPrisoner01",0x467BB,0xAAEE0,0x20167),
    (1,170,"TrophyRoomPrisoner02",0x5B205,0x103AF6,0x20167),
    (2,173,"BarracksRoomSoldier01",0xAAFAC,0xB35A9,0x4E1E2),
    (2,174,"BarracksRoomSoldier02",0x6E21C,0xB35AA,0x4E1E2),
)


def alias_catalog(data):
    selected = {MQ101} | {form for entry in FIGHT_ROLES for form in entry[3:]}
    records = {}
    for name in MASTERS:
        filename = data / name
        with filename.open("rb") as stream:
            for typ,flags,raw,fields,groups in plugin_records(stream,filename.stat().st_size,extra_types=[b"NPC_",b"REFR",b"SCEN"]):
                if typ == "TES4":
                    origins = [v.rstrip(b"\0").decode() for k,v in fields if k == b"MAST"] + [name]
                    def resolve(value,origins=origins):
                        return MASTERS.index(origins[value >> 24]) << 24 | (value & 0xffffff)
                    continue
                if typ not in {"NPC_","REFR","SCEN","QUST"}: continue
                key = resolve(raw)
                if key in selected:
                    require(not flags & 0x20,f"Deleted opening encounter record {key:x}")
                    cell = next((resolve(label) for kind,label in groups if kind==6),None)
                    records[key] = typ,fields,resolve,cell
    _,quest,resolve_quest,_ = records[MQ101]
    roles = aliases(quest)
    scripts = {r["object"]["alias"]:r["scripts"] for r in vmad(one(quest,b"VMAD"),"QUST",stage_sources=True)["aliases"]}
    result = []
    for branch,slot,role,base,marker,scene in FIGHT_ROLES:
        fields = roles[slot]
        require(one(fields,b"ALID").rstrip(b"\0").decode()==role and u32(one(fields,b"FNAM"))==0x8000,
                f"Changed alias role or protection flags on {slot}")
        require(resolve_quest(u32(one(fields,b"ALCO")))==base and u32(one(fields,b"ALCL"))==0,f"Unrecognized created alias {slot}")
        marker_alias = u32(one(fields,b"ALCA"))
        require(resolve_quest(u32(one(roles[marker_alias],b"ALFR")))==marker,f"Unexpected placement for alias {slot}")
        typ,row,_,_ = records[base]; base_fields = dict(row)
        require(typ=="NPC_" and not u32(base_fields[b"ACBS"]) & (0x2|0x20|0x800) and not {b"TPLT",b"VMAD"} & base_fields.keys(),
                f"Actor base for alias {slot} has protected, templated or scripted behavior")
        script, = scripts[slot]
        props = {p["name"].lower():p.get("integer") for p in script["properties"]}
        require(script["name"]=="mq101enemyscript" and props["myfactionpath"]==branch and props["ondeathstage"]==280,
                f"Unexpected native death or branch for {slot}")
        require(slot in {a for a,_,_ in scene_actions(records[scene][1])},f"Missing actor from native fight scene {scene:x}")
        typ,fields,resolve_marker,cell = records[marker]
        require(typ=="REFR" and cell==KEEP and resolve_marker(u32(one(fields,b"NAME"))) in {0x34,0x3b},f"Wrong marker or cell {marker:x}")
        pos = [round(v) for v in struct.unpack_from("<3f",one(fields,b"DATA"))]
        result.append(dict(alias=slot,base=base,kind="death",branch=branch,marker=marker,pos=pos))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("data",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--aliases",action="store_true",help="verify and emit only the original first-fight quest roles")
    args = parser.parse_args()
    rows = alias_catalog(args.data) if args.aliases else catalog(args.data)
    if not args.aliases and (not rows or not all(any(r["kind"] == kind for r in rows) for kind in ("open","death"))):
        raise ValueError("Missing ordinary Helgen encounter records")
    args.output.write_text("[\n" + ",\n".join("  " + json.dumps(row,separators=(",",":")) for row in rows) + "\n]\n",encoding="utf8")
