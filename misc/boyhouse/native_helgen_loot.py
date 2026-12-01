"""Derive MQ101 escape inventory candidates from the installed five stock masters."""
import argparse
from collections import Counter
from functools import lru_cache
import json
from pathlib import Path
import struct

from helgen_wagon import aliases
from quest_catalog import MASTERS
from quest_formats import bsa_members, pex, plugin_records, vmad

ITEMS = set("ALCH AMMO ARMO BOOK INGR KEYM MISC SCRL SLGM WEAP LIGH".split())
SOURCES = set("ACHR CONT FLOR LVLI LVLN NPC_ OTFT RACE REFR TREE".split())
PLAYER_BASE = 7
QUEST = 0x3372B
KEEP = 0x5DE24


def u32(data, offset=0):
    return struct.unpack_from("<I", data, offset)[0]


def scripted_grants(data, bindings):
    """Upper bound of concrete AddItem and EquipItem calls targeting Game.GetPlayer()."""
    grants = Counter()
    for _, filename, body in bsa_members(data / "Skyrim - Misc.bsa",
            lambda folder, name: folder == "scripts" and name[:-4] in bindings and name.endswith(".pex")):
        name = filename[:-4]
        methods = [f["name"] for f in pex(body)[name]["functions"]]
        script = pex(body, stage_sources=True, instruction_functions=methods)[name]
        variables = {value["backing"]: bindings[name][prop] for prop, value in script["properties"].items()
                     if "backing" in value and prop in bindings[name]}
        for func in script["functions"]:
            values = variables.copy()
            for op, args, params in func["instructions"]:
                if op in (13, 14):
                    values[args[0][1]] = values.get(args[1][1])
                elif op in (23, 25):
                    actor, method = (args[1][1], args[0][1]) if op == 23 else (args[0][1], args[1][1])
                    if op == 23 and method in ("additem", "equipitem") and values.get(actor) == "player":
                        item = values.get(params[0][1])
                        if not isinstance(item, int):
                            raise ValueError(f"Unresolved player inventory grant in {name}.{func['name']}")
                        count = params[1][1] if method == "additem" else 1
                        grants[item] += count
                    values[args[2][1]] = "player" if op == 25 and (actor, method) == ("game", "getplayer") else None
    return grants


def read_sources(data):
    bases, placed, races, race_stats = {}, {}, {}, {}
    player_offsets = None
    level_up_points = None
    player_outfit = None
    bindings = {}
    created_aliases = []
    detailed = [t.encode() for t in ITEMS | SOURCES | {"GMST"}]
    for name in MASTERS:
        path = data / name
        with path.open("rb") as stream:
            for typ, flags, raw, fields, groups in plugin_records(
                    stream, path.stat().st_size, extra_types=detailed):
                row = dict(fields)
                if typ == "TES4":
                    names = [v.rstrip(b"\0").decode() for t, v in fields if t == b"MAST"] + [name]
                    indices = [MASTERS.index(n) for n in names]

                    def resolve(value):
                        return (indices[value >> 24] << 24) | (value & 0xffffff) if value else 0
                    continue
                if typ == "GMST" and row.get(b"EDID") == b"iAVDhmsLevelUp\0":
                    level_up_points, = struct.unpack("<i", row[b"DATA"])
                    continue
                if typ not in SOURCES and typ not in ITEMS and typ != "QUST":
                    continue
                key = resolve(raw)
                if typ == "QUST" and key == QUEST:
                    # Original quest fragments refer to the player's cuffs, outfit
                    # and scripted gifts through VMAD properties. Only concrete
                    # carryable item and outfit properties become inventory roots.
                    # ALCO actors do not have a placed ACHR in the Keep. The
                    # ALCA alias identifies their spawn marker. Resolve that
                    # marker from the same winning quest before testing its cell.
                    quest_aliases = aliases(fields)
                    created_aliases = []
                    for slot in quest_aliases.values():
                        actor = dict(slot)
                        if b"ALCO" not in actor or b"ALCA" not in actor:
                            continue
                        marker = dict(quest_aliases[u32(actor[b"ALCA"])]).get(b"ALFR")
                        if marker:
                            gear = [(resolve(u32(v)), struct.unpack_from("<i", v, 4)[0])
                                    for t, v in slot if t == b"CNTO"]
                            created_aliases.append((resolve(u32(marker)), resolve(u32(actor[b"ALCO"])), gear))
                    bindings = {script["name"]: {
                        prop["name"].lower(): resolve(ref["form"]) for prop in script["properties"]
                        for ref in prop["references"] if ref["alias"] == 0xffff and ref["form"]
                    } for script in vmad(row[b"VMAD"])["scripts"]}
                    continue
                if typ not in SOURCES and typ not in ITEMS:
                    continue
                if typ in {"ACHR", "REFR"}:
                    placed.pop(key, None)
                    if flags & 0x20 or b"NAME" not in row:
                        continue
                    cell = next((resolve(label) for kind, label in groups if kind == 6), 0)
                    # Skyrim releases the player's hands inside the Keep. After
                    # the escape different bandits and reward chests reuse that
                    # same CELL, enabled by PostHelgenEncountersMarker or
                    # PostMQ101KeepMarkerREF. Their loot is from a later visit.
                    parent = row.get(b"XESP")
                    if cell == KEEP and not (parent and resolve(u32(parent)) in (0xf8240, 0xf8236)
                                             and not parent[4] & 1):
                        placed[key] = (resolve(u32(row[b"NAME"])), max(1, struct.unpack(
                            "<i", row.get(b"XCNT", b"\x01\0\0\0"))[0]))
                    continue
                if flags & 0x20:
                    bases.pop(key, None)
                    races.pop(key, None)
                    continue
                links = []
                if typ in {"CONT", "NPC_"}:
                    for t, value in fields:
                        if t == b"CNTO":
                            child, count = struct.unpack("<Ii", value)
                            links.append((resolve(child), abs(count)))
                        elif t in (b"DOFT", b"SOFT", b"INAM", b"TPLT"):
                            links.append((resolve(u32(value)), 1))
                if typ.startswith("LVL"):
                    links = [(resolve(u32(v, 4)), struct.unpack_from("<H", v, 8)[0])
                             for t, v in fields if t == b"LVLO"]
                if typ == "OTFT":
                    links = [(resolve(child), 1) for t, v in fields if t == b"INAM"
                             for child, in struct.iter_unpack("<I", v)]
                if typ in {"TREE", "FLOR"} and b"PFIG" in row:
                    links = [(resolve(u32(row[b"PFIG"])), 1)]
                spell = None
                if typ == "BOOK" and row.get(b"DATA") and row[b"DATA"][0] & 4:
                    spell = resolve(u32(row[b"DATA"], 4))
                if typ in {"RACE", "NPC_"} and (key == PLAYER_BASE or typ == "RACE" and u32(row[b"DATA"], 32) & 1):
                    races[key] = {resolve(u32(v)) for t, v in fields if t == b"SPLO"}
                    if typ == "NPC_":
                        player_outfit = resolve(u32(row[b"DOFT"]))
                        attrs = row[b"ACBS"]
                        player_offsets = (struct.unpack_from("<h", attrs, 20)[0], *struct.unpack_from("<hh", attrs, 4))
                    else:
                        race_stats[key] = (struct.unpack_from("<fff", row[b"DATA"], 36),
                                           struct.unpack_from("<fff", row[b"DATA"], 84))
                # A light can only be taken if its Can Carry flag is set.
                if typ == "LIGH" and not (u32(row[b"DATA"], 12) & 2):
                    continue
                choose_one = typ.startswith("LVL") and not row.get(b"LVLF", b"\0")[0] & 4
                bases[key] = (typ, links, spell, choose_one)
    roots = Counter()
    for base, qty in placed.values():
        roots[base] += qty
    for marker, base, gear in created_aliases:
        if marker not in placed:
            continue
        if bases[base][0] not in {"NPC_", "LVLN"}:
            raise ValueError(f"MQ101 Keep spawn is not an actor: {base:x}")
        roots[base] += 1
        for item, quantity in gear:
            if quantity <= 0:
                raise ValueError(f"MQ101 alias has invalid inventory quantity: {item:x}")
            roots[item] += quantity
    roots.update(scripted_grants(data, bindings))
    if player_offsets is None:
        raise ValueError("No PlayerBase offsets in stock masters")
    values = {}
    for race, (pools, rates) in sorted(race_stats.items()):
        values[race] = dict(zip(("health", "magicka", "stamina"),
                                (pool + offset for pool, offset in zip(pools, player_offsets))))
        for key, rate in zip(("healRate", "magickaRate", "staminaRate"), rates):
            values[race][key] = rate
            values[race][key + "Mult"] = 100.0  # Unmodified percentage multiplier.
    if not level_up_points or level_up_points < 0:
        raise ValueError("Missing iAVDhmsLevelUp allocation")
    return bases, roots, races, values, level_up_points, player_outfit


def export(data):
    bases, roots, races, values, level_up_points, player_outfit = read_sources(data)
    resolving = set()

    @lru_cache(maxsize=None)
    def yields(key):
        if key not in bases:
            return Counter()
        if key in resolving:
            raise ValueError(f"Cyclic inventory list {key:08x}")
        typ, links, _, choose_one = bases[key]
        if typ in ITEMS:
            return Counter({key: 1})
        resolving.add(key)
        result = Counter()
        for child, count in links:
            for item, qty in yields(child).items():
                if choose_one:
                    result[item] = max(result[item], count * qty)
                else:
                    result[item] += count * qty
        resolving.remove(key)
        return result

    items = Counter()
    for root, count in roots.items():
        for item, qty in yields(root).items():
            items[item] += count * qty
    # The server materializes the player base inventory and the deterministic
    # default outfit before RaceMenu ever finishes. Never mistake randomized
    # or dynamically granted loot for this original pristine placeholder.
    def deterministic(key):
        if key not in bases or bases[key][3]:
            raise ValueError(f"Non-deterministic legacy player starter list {key:x}")
        if bases[key][0] not in ITEMS:
            for child, _ in bases[key][1]:
                deterministic(child)
    deterministic(PLAYER_BASE)
    if not player_outfit or bases[player_outfit][0] != "OTFT":
        raise ValueError("Missing authored PlayerBase outfit")
    default_spells = races.pop(PLAYER_BASE)
    return {
        "items": dict(sorted(items.items())),
        "races": {k: sorted(default_spells | v) for k, v in sorted(races.items())},
        "spells": sorted({bases[k][2] for k in items if bases[k][2]}),
        "actorValues": values,
        "levelUpPoints": level_up_points,
        "legacyStarter": dict(sorted(yields(PLAYER_BASE).items())),
        "legacyOutfit": sorted(yields(player_outfit)),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    manifest = export(args.data)
    args.output.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")
