"""Read MQ101's wagon roles, authored patrol targets and package-end fragments."""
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
# All placed projectile/hazard records can carry enable-parent links as well.
PLACED = {"REFR", "ACHR", "PGRE", "PMIS", "PHZD", "PARW", "PBEA", "PFLA", "PCON", "PBAR"}
TYPES = [t.encode() for t in PLACED] + [b"WRLD", b"STAT", b"NPC_", b"ACTI", b"IDLE"]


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
    for name in MASTERS:
        path = data / name
        with path.open("rb") as stream:
            for typ, flags, raw, fields, groups in plugin_records(stream, path.stat().st_size, extra_types=TYPES):
                if typ == "TES4":
                    origins = [v.rstrip(b"\0").decode() for k, v in fields if k == b"MAST"] + [name]

                    def resolve(value, origins=origins):
                        return (MASTERS.index(origins[value >> 24]) << 24) | (value & 0xffffff)
                    continue
                if typ not in PLACED and typ not in ("QUST", "PACK", "WRLD", "STAT", "NPC_", "ACTI", "IDLE"):
                    continue
                key = resolve(raw)
                selected = key in records or key in {QUEST, WORLD, HORSE_BASE, CART_BASE, *HORSES, *CARTS, *MARKERS}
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
                if typ == "IDLE":
                    selected |= dict(fields).get(b"EDID", b"").lower().startswith(b"idlecart")
                world = next((resolve(label) for kind, label in groups if kind == 1), None)
                if typ == "REFR" and world == WORLD:
                    base = dict(fields).get(b"NAME")
                    selected |= bool(base and resolve(uint(base)) in MARKERS)
                if selected:
                    records[key] = (typ, flags, fields, world, resolve)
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


def read_function(obj, name):
    rows = [f for f in obj["functions"] if f["name"] == name and f["state"] == "" and f["flags"] == 0]
    require(len(rows) == 1, f"Missing original PEX function {name}")
    return rows[0]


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
    bindings = {row["name"]: row["properties"] for row in metadata["scripts"]}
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
    needed = {s["script"] for s in [stage10, stage12, *end_events]}
    objects = {}
    archive = data / "Skyrim - Misc.bsa"
    for _, filename, payload in bsa_members(archive, lambda folder, name: folder == "scripts" and name.endswith(".pex") and name[:-4] in needed):
        name = filename[:-4]
        require(name not in objects, f"Duplicate script {name}")
        objects[name] = pex(payload, stage_sources=True,
                            instruction_functions={stage10["function"], stage12["function"], *(e["function"] for e in end_events)})[name]
    require(needed == objects.keys(), "Missing authored wagon scripts")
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
    return {"quest": QUEST, "enableStage": 10, "seatingStage": 12, "enableRoot": HORSES[0], "enableChildren": sorted(direct), "wagons": wagons}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("--output", type=Path, help="Write the verified route and seat assignments to local JSON")
    args = parser.parse_args()
    result = verify(args.data)
    if args.output:
        args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    for w in result["wagons"]:
        print(f"Cart {w['cart']['original']:08x} horse {w['horse']['original']:08x}:",
              [len(leg["markers"]) for leg in w["patrol"]], "linked markers per leg,",
              len(w["seats"]), "authored seats, final package stage", w["completionStage"])
