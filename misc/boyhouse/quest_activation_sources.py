"""Index direct SetStage calls in authored OnActivate handlers on placed REFRs."""
import argparse
import json
from collections import Counter
from pathlib import Path

from quest_catalog import MASTERS
from quest_dependencies import fingerprint
from quest_formats import bsa_scripts, pex, plugin_records, vmad


def direct_calls(obj):
    backing = {prop["backing"]: name for name, prop in obj["properties"].items()
               if "backing" in prop}
    for fn in obj["functions"]:
        if fn["name"] != "onactivate":
            continue
        for call in fn["calls"]:
            stage = call.get("stageArgument")
            if stage is None:
                continue
            receiver = call["operands"][1]
            if receiver[0] != 1 or receiver[1] not in backing:
                continue
            if stage[0] == 1 and stage[1] not in backing:
                continue
            yield (fn["state"], call["instruction"], backing[receiver[1]],
                   stage[1] if stage[0] == 3 else backing[stage[1]])


def bind(script, calls, origins):
    props = {prop["name"].lower(): prop for prop in script["properties"]}
    if len(props) != len(script["properties"]):
        raise ValueError("Ambiguous property binding on a stage source")
    for state, instruction, receiver, stage in calls:
        prop = props.get(receiver, {})
        refs = prop.get("references", [])
        if (prop.get("type") != 1 or len(refs) != 1 or refs[0]["alias"] != 65535
                or not refs[0]["form"]):
            continue
        raw = refs[0]["form"]
        if raw >> 24 >= len(origins):
            raise ValueError("Invalid quest property plugin index")
        target = origins[raw >> 24] << 24 | raw & 0xffffff
        index = props.get(stage, {}).get("integer") if isinstance(stage, str) else stage
        if type(index) is int and 0 <= index <= 65535:
            yield {"state": state, "instruction": instruction,
                   "questId": target, "stage": index, "script": script["name"]}


def inventory(directory, archives):
    names, calls = set(), {}
    for archive in archives:
        for name, data in bsa_scripts(archive):
            if name in names:
                continue  # Same script search order as the dependency catalog.
            names.add(name)
            lowered = data.lower()
            if b"onactivate" not in lowered or not (
                    b"setstage" in lowered or b"setcurrentstageid" in lowered):
                continue
            obj = pex(data, stage_sources=True).get(name)
            if obj and (sites := list(direct_calls(obj))):
                calls[name] = sites

    placements, quests, misc_items = {}, {}, set()
    for index, master in enumerate(MASTERS):
        path = directory / master
        origins = []
        with path.open("rb") as stream:
            for typ, flags, raw, values, _ in plugin_records(
                    stream, path.stat().st_size, extra_types={b"REFR"}):
                if typ == "TES4":
                    origins = [MASTERS.index(v.rstrip(b"\0").decode()) for k, v in values
                               if k == b"MAST"] + [index]
                    continue
                if raw >> 24 >= len(origins):
                    if typ in ("QUST", "REFR"):
                        raise ValueError(f"Unaddressable {typ} in {master}: {raw:08x}")
                    continue
                key = origins[raw >> 24] << 24 | raw & 0xffffff
                placements.pop(key, None)
                quests.pop(key, None)
                misc_items.discard(key)
                if flags & 0x20:
                    continue
                if typ == "MISC":
                    misc_items.add(key)
                elif typ == "QUST":
                    stages = Counter(int.from_bytes(v[:2], "little")
                                     for k, v in values if k == b"INDX")
                    quests[key] = stages
                elif typ == "REFR":
                    fields = dict(values)
                    if b"VMAD" not in fields:
                        continue
                    if sum(k == b"VMAD" for k, _ in values) != 1:
                        raise ValueError(f"Ambiguous VMAD on placed reference {key:08x}")
                    attached = vmad(fields[b"VMAD"], typ, stage_sources=True)["scripts"]
                    rows = [dict(row, reference=key, winningPlugin=master,
                                 parentOnly=bool(fields.get(b"XAPD", b"\0")[0]))
                            for script in attached
                            for row in bind(script, calls.get(script["name"], []), origins)]
                    if rows:
                        names = [v for k, v in values if k == b"NAME"]
                        if len(names) != 1 or len(names[0]) != 4:
                            raise ValueError(f"Invalid base on stage source {key:08x}")
                        base = int.from_bytes(names[0], "little")
                        if not base or base >> 24 >= len(origins):
                            raise ValueError(f"Invalid base ID on stage source {key:08x}")
                        for row in rows:
                            row["baseId"] = origins[base >> 24] << 24 | base & 0xffffff
                        placements[key] = rows
    rows = [r for ref in sorted(placements) for r in placements[ref]
            if quests.get(r["questId"], {}).get(r["stage"]) == 1]
    for row in rows:
        row["miscItem"] = row["baseId"] in misc_items
    return {"schemaVersion": 1, "sources": [fingerprint(directory / p) for p in MASTERS]
            + [fingerprint(a) for a in archives],
            "placements": len({r["reference"] for r in rows}),
            "miscItemPlacements": len({r["reference"] for r in rows if r["miscItem"]}),
            "quests": len({r["questId"] for r in rows}), "sites": rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--archive", type=Path, action="append")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    sources = args.archive or [args.data_dir / "Skyrim - Misc.bsa"]
    if args.output.resolve() in {p.resolve() for p in [*sources, *(args.data_dir / n for n in MASTERS)]}:
        parser.error("The report requires a path separate from the original masters and archives")
    report = inventory(args.data_dir, sources)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
