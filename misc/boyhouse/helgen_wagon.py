"""Verify MQ101's wagon roles, patrol paths and first escape routes into Helgen Keep."""
import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import struct

from quest_catalog import MASTERS
from quest_formats import bsa_members, pex, plugin_records, vmad

QUEST, WORLD, CART_BASE, HORSE_BASE = 0x3372B, 0x3C, 0x75C16, 0xB9E1D
MARKERS = {0x34, 0x3B}
HORSES = (0xB9DF2, 0xBB971)
CARTS = (0xB9DF3, 0xBB970)
KEEP = 0x5DE24
TRIGGER_BASE = 0x103AF3
TRIGGER_SCRIPT = "mq101insidehelgensetstagescript"
# Companion, quest alias, exterior door, reciprocal interior door, trigger,
# original interior door base, MQ101 branch stage and FactionPath value.
ENTRANCES = (
    ("Hadvar", 98, 0x25FB2, 0x909D2, 0x103AF4, 0x4203A, 210, 1),
    ("Ralof", 99, 0x25FAE, 0x5DF95, 0x103AF5, 0x439C4, 220, 2),
)
# Cart 1 prisoners without ride-scene actions. Each keeps a quest alias and
# participates in the Helgen execution after their original exit animation.
# alias, location ref type, placed actor, actor base, seat, exit argument,
# stageOnExit, arrival scene package and package destination
GUEST_PRISONERS = (
    (42, 0x654F2, 0x654F0, 0xCD6BD, "B", 2, 52, 0xAA7C3, 0xAA7B7),
    (43, 0x654F3, 0x654EF, 0x1098A1, "D", 3, 60, 0xAA7C4, 0xAA7B6),
    (44, 0x654F4, 0x654EE, 0xCD6BC, "A", 1, 52, 0xAA7C5, 0xAA7C0),
)
RIDE_SCENES = (0xBECD4, 0x4679B)
ARRIVAL_SCENE = 0xCD68E
# All placed projectile/hazard records can carry enable-parent links as well.
PLACED = {"REFR", "ACHR", "PGRE", "PMIS", "PHZD", "PARW", "PBEA", "PFLA", "PCON", "PBAR"}
TYPES = [t.encode() for t in PLACED] + [b"WRLD", b"CELL", b"DOOR", b"STAT", b"NPC_", b"ACTI", b"IDLE"]


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def one(fields, key):
    values = [value for tag, value in fields if tag == key]
    require(len(values) == 1, f"Expected one {key!r}")
    return values[0]


def uint(value):
    return struct.unpack("<I", value)[0]


def edid(fields):
    return one(fields, b"EDID").rstrip(b"\0").decode()


def collect(data):
    records, parents = {}, {}
    prisoner_types = {entry[1] for entry in GUEST_PRISONERS}
    required = {QUEST, WORLD, HORSE_BASE, CART_BASE, *HORSES, *CARTS, *MARKERS,
                KEEP, TRIGGER_BASE, 0x31897, 0xF8214, 0xF8236, *RIDE_SCENES, ARRIVAL_SCENE}
    for _, _, actor, base, _, _, _, package, marker in GUEST_PRISONERS:
        required.update((actor, base, package, marker))
    for _, _, outer, inner, trigger, base, _, _ in ENTRANCES:
        required.update((outer, inner, trigger, base))
    for name in MASTERS:
        path = data / name
        with path.open("rb") as stream:
            for typ, flags, raw, fields, groups in plugin_records(stream, path.stat().st_size, extra_types=TYPES):
                if typ == "TES4":
                    origins = [v.rstrip(b"\0").decode() for k, v in fields if k == b"MAST"] + [name]

                    def resolve(value, origins=origins):
                        return (MASTERS.index(origins[value >> 24]) << 24) | (value & 0xffffff)
                    continue
                if typ not in PLACED and typ not in ("QUST", "SCEN", "PACK", "WRLD", "CELL", "DOOR", "STAT", "NPC_", "ACTI", "IDLE"):
                    continue
                key = resolve(raw)
                selected = key in records or key in required
                if typ in PLACED:
                    parents.pop(key, None)
                    links = [v for k, v in fields if k == b"XESP"]
                    if links and not flags & 0x20:
                        require(len(links) == 1 and len(links[0]) == 8, "Invalid enable-parent placement")
                        parent, state = struct.unpack("<IB3x", links[0])
                        parents[key] = (resolve(parent), state)
                        selected |= resolve(parent) == HORSES[0]
                if typ == "PACK":
                    selected |= dict(fields).get(b"EDID", b"").startswith(b"MQ101CartHorse")
                if typ == "ACHR":
                    selected |= any(resolve(raw_type) in prisoner_types for tag, value in fields if tag == b"XLRT"
                                    for raw_type, in struct.iter_unpack("<I", value))
                if typ == "IDLE":
                    selected |= dict(fields).get(b"EDID", b"").lower().startswith(b"idlecart")
                world = next((resolve(label) for kind, label in groups if kind == 1), None)
                if typ == "REFR" and world == WORLD:
                    base = dict(fields).get(b"NAME")
                    selected |= bool(base and resolve(uint(base)) in MARKERS)
                if selected:
                    frame = world or next((resolve(label) for kind, label in groups if kind == 6), None)
                    records[key] = (typ, flags, fields, frame, resolve)
    return records, parents


def record(records, key, expected):
    value = records.get(key)
    require(value and value[0] == expected and not value[1] & 0x20, f"Missing or deleted {expected} {key:08x}")
    return value


def placed(records, key, typ, bases):
    _, _, fields, world, resolve = record(records, key, typ)
    base = resolve(uint(one(fields, b"NAME")))
    require(world == WORLD and base in bases, f"Unexpected placement for {key:08x}")
    pos = struct.unpack("<6f", one(fields, b"DATA"))
    require(all(math.isfinite(v) for v in pos), f"Nonfinite transform for {key:08x}")
    return {"original": key, "base": base, "world": world, "position": pos[:3], "rotation": pos[3:]}


def patrol_chain(records, start):
    chain, seen = [], set()
    while True:
        require(start not in seen, "Linked patrol markers form a cycle")
        seen.add(start)
        chain.append(placed(records, start, "REFR", MARKERS))
        _, _, fields, _, resolve = records[start]
        links = []
        for tag, value in fields:
            if tag == b"XLKR":
                keyword, target = struct.unpack("<II", value)
                if keyword == 0:
                    links.append(resolve(target))
        if not links:
            return chain
        require(len(links) == 1, "Ambiguous linked patrol marker")
        start = links[0]


def aliases(fields):
    result, current = {}, None
    for tag, value in fields:
        if tag in (b"ALST", b"ALLS"):
            current = uint(value)
            require(current not in result, "Duplicate MQ101 alias")
            result[current] = []
        elif tag == b"ALED":
            current = None
        elif current is not None:
            result[current].append((tag, value))
    return result


def package_route(records, key):
    _, _, fields, _, resolve = record(records, key, "PACK")
    require([v for k, v in fields if k == b"ANAM"].count(b"SingleRef\0") == 1,
            "Patrol template needs one specific reference")
    kind, target, radius = struct.unpack("<III", one(fields, b"PTDA"))
    require(kind == radius == 0, "Unexpected patrol target parameters")
    conditions = []
    for tag, value in fields:
        if tag == b"CTDA":
            flags, stage, function, quest = struct.unpack_from("<B3xfH2xI", value)
            require(len(value) == 32 and flags in (0x60, 0x80) and function == 58 and
                    resolve(quest) == QUEST and uint(value[20:24]) == 0 and
                    stage.is_integer(), "Unexpected patrol package stage condition")
            conditions.append({"comparison": ">=" if flags == 0x60 else "<", "stage": int(stage)})
    return {"package": key, "stageConditions": conditions, "markers": patrol_chain(records, resolve(target))}


def stage12_roles(script, function, props, quest_aliases, resolve, records):
    # Track local assignments and casts of quest alias references. The 3D wait
    # loop only updates temporary booleans. Require the authored vehicle and
    # idle calls themselves to form a straight-line tail outside that loop.
    variables, tethers, riders, idles = {}, {}, {}, {}
    first_tether = None
    branches = []
    instructions = function["instructions"]
    bindings = {p["name"].lower(): p["references"] for p in props}
    for name, desc in script["properties"].items():
        refs = bindings.get(name)
        if not refs or len(refs) != 1 or not desc.get("backing"):
            continue
        ref = refs[0]
        if resolve(ref["form"]) == QUEST and ref["alias"] in quest_aliases:
            variables[desc["backing"]] = ("binding", ref["alias"])
        elif ref["form"] and ref["alias"] == 0xffff:
            variables[desc["backing"]] = ("form", resolve(ref["form"]))
    for i, (op, args, parameters) in enumerate(instructions):
        if op in (13, 14):
            variables[args[0][1]] = variables.get(args[1][1])
        elif op in (23, 25):
            left, right, output, _ = [v for _, v in args]
            method, receiver = (left, right) if op == 23 else (right, left)
            obj = variables.get(receiver)
            param = variables.get(parameters[0][1]) if len(parameters) == 1 and parameters[0][0] == 1 else None
            result = None
            if op == 23 and method in ("getref", "getactorref") and obj and obj[0] == "binding":
                result = ("alias", obj[1])
            elif op == 25 and receiver == "game" and method == "getplayer":
                result = ("player", 0x14)
            elif op == 23 and method in ("tethertohorse", "setvehicle", "playidle"):
                require(obj and param, f"Unresolved {method} operand")
                output_map = {"tethertohorse": tethers, "setvehicle": riders, "playidle": idles}[method]
                require(obj not in output_map, f"Duplicate {method} assignment")
                output_map[obj] = param
                if first_tether is None:
                    require(method == "tethertohorse", "Expected the horse tethers before seats")
                    first_tether = i
            variables[output] = result
        elif op in (20, 21, 22):
            require(first_tether is None and args[-1][0] == 3, "Unexpected branch in seat assignment")
            branches.append(i + args[-1][1])
        elif args and args[0][0] == 1:
            # Unrelated arithmetic and comparisons invalidate their destination.
            variables.pop(args[0][1], None)
    require(first_tether is not None and all(0 <= target < first_tether for target in branches),
            "A branch can skip the authored seat setup")
    require(tethers == {("alias", 116): ("alias", 93), ("alias", 117): ("alias", 94)},
            "Original cart-to-horse assignment changed")
    require(len(riders) == 10 and riders.keys() == idles.keys() and riders.get(("player", 0x14)) == ("alias", 117),
            "Incomplete original cart passenger assignment")
    seats = defaultdict(list)
    for rider, cart in riders.items():
        require(cart in tethers and rider[0] in ("alias", "player") and idles[rider][0] == "form",
                "Invalid authored rider, cart or seating idle")
        record(records, idles[rider][1], "IDLE")
        seats[cart[1]].append({"alias": rider[1] if rider[0] == "alias" else None,
                               "role": one(quest_aliases[rider[1]], b"ALID").rstrip(b"\0").decode()
                               if rider[0] == "alias" else "PlayerRef", "idle": idles[rider][1]})
    require(all(len(seats[id_]) == 5 for _, id_ in tethers), "Unexpected seat count")
    return seats


def read_function(obj, name, state=""):
    rows = [f for f in obj["functions"] if f["name"] == name and f["state"] == state and f["flags"] == 0]
    require(len(rows) == 1, f"Missing original PEX function {name}")
    return rows[0]


def scene_actions(fields):
    """Only actor actions count. An ALID in the scene's cast list is a declaration."""
    result, action = [], None
    for tag, value in fields:
        if tag == b"ANAM":
            if action is None:
                require(len(value) == 2, "Malformed scene action start")
                action = [(tag, value)]
            else:
                require(not value, "Unterminated scene action")
                result.append((uint(one(action, b"ALID")), int.from_bytes(action[0][1], "little"), action))
                action = None
        elif action is not None:
            action.append((tag, value))
    require(action is None, "Unterminated scene action")
    return result


def check_ride_role(alias, scenes):
    require(all(all(actor != alias for actor, _, _ in actions) for actions in scenes),
            f"Alias {alias} performs an action during the wagon ride")


def ride_substitutions(records, parents, aq, metadata, resolve, seats, objects):
    q = "qf_mq101_0003372b"
    quest_props = {p["name"].lower(): p for s in metadata["scripts"] if s["name"] == "mq101questscript"
                   for p in s["properties"]}

    def fragment(stage):
        row, = [f for f in metadata["fragments"] if f["stage"] == stage and f["log"] == 0]
        require(row["script"] == q, "Unexpected MQ101 dismount fragment")
        return read_function(objects[q], row["function"])["instructions"]

    def scene(key):
        _, _, fields, _, resolve_scene = record(records, key, "SCEN")
        # The owner PNAM follows the action records (packages also carry PNAM).
        require(resolve_scene(uint([v for k, v in fields if k == b"PNAM"][-1])) == QUEST,
                "Wrong parent on MQ101 scene")
        return scene_actions(fields)

    def idle(key, name):
        fields = record(records, key, "IDLE")[2]
        require(edid(fields) == name and one(fields, b"ENAM").rstrip(b"\0").decode() == name,
                "Unexpected cart idle or animation event")
        return key

    ride = [scene(key) for key in RIDE_SCENES]
    arrival = scene(ARRIVAL_SCENE)
    stopped, dismount = fragment(40), fragment(50)
    exit_code = read_function(objects["mq101questscript"], "exitcart")["instructions"]
    require(any(op == 23 and args[0] == (1, "registerforanimationevent") and parms[-1:] == [(2, "exitcartend")]
                for op, args, parms in exit_code), "Missing original exit animation registration")
    role_table = {row["alias"]: row for row in seats[116]}
    helgen = resolve(uint(one(aq[63], b"ALFL")))
    result = []
    for alias, loc_type, actor, base, seat, number, exit_stage, package, marker in GUEST_PRISONERS:
        row = role_table[alias]
        check_ride_role(alias, ride)
        source = aq[alias]
        require(uint(one(source, b"ALFA")) == 63 and resolve(uint(one(source, b"ALRT"))) == loc_type,
                "Unexpected prisoner alias source")
        candidates = []
        for key, (typ, flags, fields, _, resolve_placed) in records.items():
            if typ != "ACHR" or flags & 0x20 or not any(k == b"XLCN" and resolve_placed(uint(v)) == helgen for k,v in fields):
                continue
            if any(resolve_placed(raw_type) == loc_type for k,v in fields if k == b"XLRT"
                   for raw_type, in struct.iter_unpack("<I", v)):
                candidates.append(key)
        require(candidates == [actor] and actor not in parents and not records[actor][1] & 0x800,
                "Prisoner alias requires one initially enabled original actor")
        placed(records, actor, "ACHR", {base})
        acbs = one(record(records, base, "NPC_")[2], b"ACBS")
        require(not uint(acbs[:4]) & 2 and not any(k == b"TPLT" for k, _ in records[base][2]),
                "Prisoner base became essential or template-dependent")
        role_variable = (1, objects[q]["properties"]["alias_" + row["role"].lower()]["backing"])
        stop_prop = f"idlecartpassenger{seat.lower()}idle"
        stop_id, = quest_props[stop_prop]["references"]
        require(any(get[0] == 23 and get[1][:2] == [(1, "getactorref"), role_variable] and
                    prop[0] == 28 and prop[1][:2] == [(1, stop_prop), (1, "kmyquest")] and
                    play[0] == 23 and play[1][:2] == [(1, "playidle"), get[1][2]] and play[2] == [prop[1][2]]
                    for get, prop, play in zip(stopped, stopped[1:], stopped[2:])), "Wrong stopped passenger idle")
        require(any(op == 23 and args[:2] == [(1, "exitcart"), (1, "kmyquest")] and
                    parms == [role_variable, (3, number)] for op, args, parms in dismount),
                "Stage 50 no longer dismounts the original passenger")
        exit_prop = f"idlecartpassenger{seat.lower()}exit"
        exit_id, = quest_props[exit_prop]["references"]
        exit_var = (1, objects["mq101questscript"]["properties"][exit_prop]["backing"])
        require(any(eq[0] == 15 and eq[1][1:] == [(1,"seat"),(3,number)] and
                    jump[0] == 22 and jump[1] == [eq[1][0], (3,3)] and
                    play[0] == 23 and play[1][:2] == [(1,"playidle"),(1,"cartactor")] and play[2] == [exit_var]
                    for eq,jump,play in zip(exit_code,exit_code[1:],exit_code[2:])), "Wrong exit animation")
        require(stop_id["alias"] == exit_id["alias"] == 0xffff, "Seat idles must be original forms")
        alias_scripts, = [a["scripts"] for a in metadata["aliases"] if a["object"]["alias"] == alias and
                          resolve(a["object"]["form"]) == QUEST]
        stage_binding, = [p for s in alias_scripts if s["name"] == "mq101cartriderscript" for p in s["properties"]
                          if p["name"].lower() == "stageonexit"]
        require(stage_binding.get("integer") == exit_stage, "Changed prisoner's exit contribution")
        assigned = [dict(action)[b"PNAM"] for actor_id, kind, action in arrival if actor_id == alias and kind == 1]
        require([records[ARRIVAL_SCENE][4](uint(v)) for v in assigned] == [package], "Wrong arrival package")
        pack_fields, resolve_pack = records[package][2], record(records, package, "PACK")[4]
        mode, dest, radius = struct.unpack("<III", one(pack_fields, b"PLDT"))
        require(mode == radius == 0 and resolve_pack(dest) == marker, "Wrong post-dismount arrival marker")
        result.append({"alias": alias, "cart": CARTS[0], "original": actor, "base": base,
                       "swayIdle": idle(row["idle"], f"IdleCartPrisoner{seat}Sway"),
                       "stoppedIdle": idle(resolve(stop_id["form"]), f"IdleCartPrisoner{seat}Idle"),
                       "exitIdle": idle(resolve(exit_id["form"]), f"IdleCartPrisoner{seat}Exit"),
                       "exitSeatNumber": number, "stageOnExit": exit_stage, "arrivalPackage": package,
                       "arrivalMarker": placed(records, marker, "REFR", MARKERS)})
    return result


def keep_door(records, parents, original, destination, frame, base, parent):
    _, _, fields, located, resolve = record(records, original, "REFR")
    record(records, base, "DOOR")
    record(records, parent, "REFR")
    require(located == frame and resolve(uint(one(fields, b"NAME"))) == base,
            f"Unexpected Keep door placement {original:08x}")
    require(parents.get(original) == (parent, 1), "Unexpected inverse Keep door enable parent")
    target, *landing, flags = struct.unpack("<I6fI", one(fields, b"XTEL"))
    require(resolve(target) == destination and flags == 0, "Keep door XTEL does not lead to its paired door")
    require(all(math.isfinite(value) for value in landing), "Invalid Keep door landing")
    return {"original": original, "worldOrCell": frame, "base": base, "destination": destination,
            "landingPosition": landing[:3], "landingRotation": landing[3:], "inverseEnableParent": parent}


def bound_script(fields, typ, name):
    script, = vmad(one(fields, b"VMAD"), typ, stage_sources=True)["scripts"]
    require(script["name"] == name, f"Unexpected script on {typ}")
    return {p["name"].lower(): p for p in script["properties"]}


def check_keep_trigger(obj):
    # Check both conditions, their false jump destinations, and the three
    # successful calls. Follow the real temporaries so neither a different
    # reference nor a different quest property can satisfy the guards.
    state = "waitingforplayer"
    require(obj["autoState"] == state and obj["parent"] == "objectreference", "Unexpected Keep trigger state")
    code = read_function(obj, "ontriggerenter", state)["instructions"]
    require([op for op, _, _ in code] == [25, 14, 14, 15, 22, 23, 16, 22, 23, 23, 23, 20, 20],
            "Unexpected Keep trigger control flow")
    args = [a for _, a, _ in code]
    quest = (1, obj["properties"]["mq101"]["backing"])
    stage = (1, obj["properties"]["ifactionstage"]["backing"])
    require(args[0][:2] == [(1, "game"), (1, "getplayer")] and not code[0][2] and
            args[1][1] == args[0][2] and args[2][1] == args[1][0] and
            args[3][1:] == [(1, "triggerref"), args[2][0]] and args[4] == [args[3][0], (3, 9)],
            "Keep trigger no longer requires the player")
    require(args[5][:2] == [(1, "getstage"), quest] and not code[5][2] and
            args[6][1:] == [args[5][2], (3, 200)] and args[7] == [args[6][0], (3, 5)] and
            args[8][:2] == [(1, "setstage"), quest] and code[8][2] == [stage],
            "Unexpected Keep trigger stage guard or effect")
    require(args[9][:2] == [(1, "gotostate"), (1, "self")] and code[9][2] == [(2, "hasbeentriggered")] and
            args[10][:2] == [(1, "disable"), (1, "self")] and code[10][2] == [(5, 0)] and
            args[11] == args[12] == [(3, 1)], "Unexpected Keep trigger cleanup")


def faction_path(function):
    # The compiled fragment casts self to MQ101QuestScript, assigns one
    # integer property on it, then dispatches the shared Keep stage.
    code = function["instructions"]
    require([op for op, _, _ in code] == [14, 13, 14, 13, 13, 29, 23], "Unexpected Keep branch fragment")
    args = [a for _, a, _ in code]
    source = (1, "self")
    for dst, src in args[:4]:
        require(src == source and dst[0] == 1, "FactionPath receiver does not derive from the quest")
        source = dst
    dest, value = args[4]
    require(value[0] == 3 and function["types"].get(source[1]) == "mq101questscript" and
            args[5] == [(1, "factionpath"), source, dest] and args[6][:2] == [(1, "setstage"), (1, "self")] and
            code[6][2] == [(3, 200)], "Unexpected FactionPath write or shared Keep stage")
    return value[1]


def keep_entrances(records, parents, aq, resolve_quest, branches, objects):
    cell = record(records, KEEP, "CELL")[2]
    require(edid(cell) == "HelgenKeep01" and one(cell, b"DATA")[0] & 1, "Expected the original Keep interior")
    base = record(records, TRIGGER_BASE, "ACTI")
    properties = bound_script(base[2], "ACTI", TRIGGER_SCRIPT)
    owner, = properties["mq101"]["references"]
    require(owner["alias"] == 0xffff and base[4](owner["form"]) == QUEST, "Trigger base references another quest")
    check_keep_trigger(objects[TRIGGER_SCRIPT])
    require(objects["mq101questscript"]["properties"]["factionpath"]["type"] == "int", "FactionPath must be an integer")
    routes = []
    for companion, alias, outside, inside, trigger, door_base, stage, path in ENTRANCES:
        require(resolve_quest(uint(one(aq[alias], b"ALFR"))) == inside, "Swapped MQ101 interior door aliases")
        outer = keep_door(records, parents, outside, inside, WORLD, 0x31897, 0xF8214)
        inner = keep_door(records, parents, inside, outside, KEEP, door_base, 0xF8236)
        _, _, fields, frame, resolve = record(records, trigger, "REFR")
        primitive = one(fields, b"XPRM")
        require(frame == KEEP and resolve(uint(one(fields, b"NAME"))) == TRIGGER_BASE and
                len(primitive) == 32 and uint(primitive[28:]) == 1, "Expected a placed Keep entry trigger box")
        x, y, z, pitch, roll, yaw = struct.unpack("<6f", one(fields, b"DATA"))
        half_x, half_y, half_z = struct.unpack_from("<3f", primitive)
        dx, dy = outer["landingPosition"][0] - x, outer["landingPosition"][1] - y
        require(pitch == roll == 0 and all(math.isfinite(v) for v in (x, y, z, yaw, half_x, half_y, half_z))
                and min(half_x, half_y, half_z) > 0 and
                abs(math.cos(yaw) * dx + math.sin(yaw) * dy) <= half_x and
                abs(-math.sin(yaw) * dx + math.cos(yaw) * dy) <= half_y,
                "Exterior landing does not match the horizontal footprint of its Keep trigger")
        props = bound_script(fields, "REFR", TRIGGER_SCRIPT)
        require(set(props) == {"ifactionstage"} and props["ifactionstage"].get("integer") == stage,
                "Wrong MQ101 stage at the Keep entrance")
        binding, = [f for f in branches if f["stage"] == stage]
        require(faction_path(read_function(objects[binding["script"]], binding["function"])) == path,
                "MQ101 branch assigns the wrong FactionPath")
        routes.append({"companion": companion, "questDoorAlias": alias, "exteriorDoor": outer, "interiorDoor": inner,
                       "entryTrigger": trigger, "triggerBase": TRIGGER_BASE, "triggerPosition": [x, y, z],
                       "branchStage": stage, "factionPath": path})
    return {"cell": KEEP, "triggerStageBelow": 200, "sharedStage": 200, "routes": routes}


def verify(data):
    records, parents = collect(data)
    direct = {key: flag for key, (parent, flag) in parents.items() if parent == HORSES[0]}
    require(direct == {CARTS[0]: 0, CARTS[1]: 0, HORSES[1]: 0, 0x654E1: 0, 0xA9DE7: 0} and
            not any(parent in direct for parent, _ in parents.values()) and HORSES[0] not in parents and
            records[HORSES[0]][1] & 0x800, "Unexpected initial cart enable-parent tree")
    require(edid(record(records, WORLD, "WRLD")[2]) == "Tamriel", "Helgen requires Tamriel")
    require(edid(record(records, CART_BASE, "ACTI")[2]) == "CartPassenger", "Unexpected cart base")
    require(edid(record(records, HORSE_BASE, "NPC_")[2]) == "MQ101CartHorse", "Unexpected horse base")
    _, _, fields, _, resolve = record(records, QUEST, "QUST")
    require(edid(fields) == "MQ101", "Missing Unbound")
    aq = aliases(fields)
    for alias, escort in [(114, 0xA9DE7), (115, 0x654E1)]:
        require(resolve(uint(one(aq[alias], b"ALFR"))) == escort and record(records, escort, "ACHR")[3] == WORLD,
                "Unexpected MQ101 escort horse")
    metadata = vmad(one(fields, b"VMAD"), stage_sources=True)
    stage10, = [r for r in metadata["fragments"] if r["stage"] == 10 and r["log"] == 0]
    stage12, = [r for r in metadata["fragments"] if r["stage"] == 12 and r["log"] == 0]
    branches = [r for r in metadata["fragments"] if r["stage"] in (210, 220) and r["log"] == 0]
    bindings = {row["name"]: row["properties"] for row in metadata["scripts"]}
    require("mq101questscript" in bindings, "MQ101 has no faction-path script")
    wagons, end_events = [], []
    for index, (horse, cart) in enumerate(zip(HORSES, CARTS), start=1):
        horse_alias, cart_alias = 92 + index, 115 + index
        require(resolve(uint(one(aq[horse_alias], b"ALFR"))) == horse and
                resolve(uint(one(aq[cart_alias], b"ALFR"))) == cart, "Unexpected MQ101 cart or horse alias")
        legs = {}
        # The VM considers alias packages in priority order (later legs first).
        # Read the authored stage filters for each, rather than assuming a distance or clock.
        for tag, value in aq[horse_alias]:
            if tag != b"ALPC":
                continue
            pid = resolve(uint(value))
            if pid not in records:
                continue
            package_fields = record(records, pid, "PACK")[2]
            name = edid(package_fields)
            prefix = f"MQ101CartHorse{index}Patrol"
            if not name.startswith(prefix):
                continue
            leg = int(name[len(prefix):])
            require(leg not in legs, "Duplicate patrol leg")
            legs[leg] = package_route(records, pid)
            if leg == 5:
                require(records[pid][4](uint(one(package_fields, b"QNAM"))) == QUEST, "Wrong terminal package owner")
                end, = vmad(one(package_fields, b"VMAD"), "PACK")["fragments"]
                require(end["event"] == 1, "Missing end-of-package fragment")
                end_events.append(end)
        require(list(legs) == [5, 4, 3, 2, 1], "Incomplete or reordered patrol package priority")
        route = [legs[n] for n in range(1, 6)]
        expected = [[(">=", 15), ("<", 20)], [(">=", 20)], [(">=", 22)], [(">=", 30)], [("<", 60), (">=", 37)]]
        require([[(c["comparison"], c["stage"]) for c in item["stageConditions"]] for item in route] == expected,
                "Unexpected MQ101 patrol intervals")
        wagons.append({"cart": placed(records, cart, "REFR", {CART_BASE}),
                       "horse": placed(records, horse, "ACHR", {HORSE_BASE}), "patrol": route})
    dismount = [row for row in metadata["fragments"] if row["stage"] in (40, 50) and row["log"] == 0]
    fragments = [stage10, stage12, *end_events, *branches, *dismount]
    needed = {s["script"] for s in fragments} | {TRIGGER_SCRIPT, "mq101questscript"}
    objects = {}
    archive = data / "Skyrim - Misc.bsa"
    for _, filename, payload in bsa_members(archive, lambda folder, name: folder == "scripts" and name.endswith(".pex") and name[:-4] in needed):
        name = filename[:-4]
        require(name not in objects, f"Duplicate script {name}")
        objects[name] = pex(payload, stage_sources=True,
                            instruction_functions={"ontriggerenter", "exitcart", *(r["function"] for r in fragments)})[name]
    require(needed == objects.keys(), "Missing authored Helgen scripts")
    startup = objects[stage10["script"]]
    root_alias, = [p for p in bindings[stage10["script"]] if p["name"].lower() == "alias_carthorse1"]
    root_ref, = root_alias["references"]
    require(resolve(root_ref["form"]) == QUEST and root_ref["alias"] == 93, "Unexpected stage 10 enable root")
    root_var = startup["properties"]["alias_carthorse1"]["backing"]
    ops = read_function(startup, stage10["function"])["instructions"]
    calls = [(prev, call) for prev, call in zip(ops, ops[1:]) if
             prev[0] == 23 and prev[1][:2] == [(1, "getref"), (1, root_var)] and not prev[2] and
             call[0] == 23 and call[1][:2] == [(1, "enable"), prev[1][2]] and call[2] == [(5, 0)]]
    require(len(calls) == 1, "Expected stage 10 to enable the cart horse without a fade")
    obj = objects[stage12["script"]]
    require(obj["parent"] == "quest", "Unexpected stage script parent")
    seats = stage12_roles(obj, read_function(obj, stage12["function"]), bindings[stage12["script"]], aq, resolve, records)
    for i, (w, binding) in enumerate(zip(wagons, end_events)):
        obj = objects[binding["script"]]
        instructions = read_function(obj, binding["function"])["instructions"]
        require(obj["parent"] == "package" and len(instructions) == 2, "Unexpected package-end implementation")
        (op, a, p), (op2, b, p2) = instructions
        stage = (41, 39)[i]
        require(op == op2 == 23 and a[:2] == [(1,"getowningquest"),(1,"self")] and not p and
                b[:2] == [(1,"setstage"),a[2]] and p2 == [(3,stage)], "Unexpected MQ101 package-end stage")
        w["completionStage"], w["seats"] = stage, seats[116+i]
    return {"quest": QUEST, "enableStage": 10, "seatingStage": 12, "enableRoot": HORSES[0], "enableChildren": sorted(direct),
            "wagons": wagons, "rideSubstitutions": ride_substitutions(records, parents, aq, metadata, resolve, seats, objects),
            "keepEscape": keep_entrances(records, parents, aq, resolve, branches, objects)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("--output", type=Path, help="Write the verified wagon and escape routes to local JSON")
    args = parser.parse_args()
    result = verify(args.data)
    if args.output:
        args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    for w in result["wagons"]:
        print(f"Cart {w['cart']['original']:08x} horse {w['horse']['original']:08x}:",
              [len(leg["markers"]) for leg in w["patrol"]], "linked markers per leg,",
              len(w["seats"]), "authored seats, final package stage", w["completionStage"])
    for r in result["keepEscape"]["routes"]:
        print(f"{r['companion']}: {r['exteriorDoor']['original']:08x} -> {r['interiorDoor']['original']:08x},",
              f"trigger {r['entryTrigger']:08x}, stage {r['branchStage']}, FactionPath {r['factionPath']}")
