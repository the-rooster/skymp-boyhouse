"""Compare two gameplay captures from helgen-intro-observer.js, without printing dialogue."""
import argparse
from difflib import SequenceMatcher
from itertools import pairwise
import json
from math import dist
from pathlib import Path
from statistics import median


def read_capture(path, until_naming=False):
    lines, frames = [], []
    reached_naming = False
    with path.open(encoding="utf-8-sig") as source:
        for row in source:
            fields = row.strip().split(" ", 2)
            if len(fields) != 3:
                continue
            _, kind, payload = fields
            if until_naming and kind == "open" and json.loads(payload) == "RaceSex Menu":
                reached_naming = True
                break
            if kind == "subtitle":
                text = json.loads(payload).strip()
                if text:
                    lines.append(text)
            elif kind == "frame-window":
                frames.extend(json.loads(payload))
    if until_naming and not reached_naming:
        raise ValueError(f"{path.name} ended before character creation opened")
    return lines, frames


def motion(frames, lo, hi):
    # Only adjacent original frames can measure a stall. Selecting two
    # disjoint portions of the route must not create an artificial long frame.
    times, cart_speeds, freezes, tether = [], [], [], []
    turns = {"cart": [], "horse": []}
    stopped_ms = 0
    for a, b in pairwise(frames):
        if not (lo <= a[4] <= hi and lo <= b[4] <= hi):
            stopped_ms = 0
            continue
        dt = b[0] - a[0]
        if dt <= 0:
            continue
        times.append(dt)
        travel = dist(a[4:7], b[4:7])
        cart_speeds.append(1000 * travel / dt)
        stopped_ms = stopped_ms + dt if travel < 0.001 else 0
        freezes.append(stopped_ms)
        tether.append(dist(b[4:7], b[7:10]))
        if len(a) >= 16 and len(b) >= 16:
            for label, i in (("cart", 10), ("horse", 13)):
                change = [(end - start + 180) % 360 - 180 for start, end in zip(a[i:i+3], b[i:i+3])]
                turns[label].append(1000 * dist(change, [0, 0, 0]) / dt)
    if not times:
        raise ValueError("No consecutive frames on the same part of the approach road")
    result = {
        "measuredIntervals": len(times),
        "frameTimeMsP95": sorted(times)[round((len(times) - 1) * 0.95)],
        "medianCartUnitsPerSecond": round(median(cart_speeds), 1),
        "longestStationaryCartMs": max(freezes),
        "medianHorseCartDistance": round(median(tether), 1),
    }
    for part, speeds in turns.items():
        if speeds:
            result[part + "AngularSpeedDegPerSecP95"] = round(sorted(speeds)[round((len(speeds) - 1) * 0.95)], 1)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stock", type=Path)
    parser.add_argument("multiplayer", type=Path)
    parser.add_argument("--stock-motion", type=Path, help="Stock capture from a separate run with frame sampling")
    parser.add_argument("--until-naming", action="store_true", help="Compare both runs through Hadvar opening character creation")
    args = parser.parse_args()
    try:
        stock, reference_frames = read_capture(args.stock, args.until_naming)
        played, party_frames = read_capture(args.multiplayer, args.until_naming)
    except ValueError as error:
        parser.error(str(error))
    if args.stock_motion:
        _, reference_frames = read_capture(args.stock_motion)
    if not all((stock, played, reference_frames, party_frames)):
        parser.error("Each capture must contain subtitles and moving wagon frames")
    lo = max(min(row[4] for row in capture) for capture in (reference_frames, party_frames))
    hi = min(max(row[4] for row in capture) for capture in (reference_frames, party_frames))
    matches = SequenceMatcher(None, stock, played, autojunk=False).get_matching_blocks()
    prefix = matches[0].size if matches[0].a == matches[0].b == 0 else 0
    print(json.dumps({
        "stockSubtitles": len(stock),
        "multiplayerSubtitles": len(played),
        "identicalOpeningLinesInSequence": prefix,
        "exactDialogueSequence": stock == played,
        "sharedInOrder": sum(m.size for m in matches),
        "stockMotion": motion(reference_frames, lo, hi),
        "multiplayerMotion": motion(party_frames, lo, hi),
    }, indent=2))
    return 0 if stock == played else 1


if __name__ == "__main__":
    raise SystemExit(main())
