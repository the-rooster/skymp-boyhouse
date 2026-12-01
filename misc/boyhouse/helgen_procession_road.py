"""Bake the wagon road from MQ101 patrol markers and the installed Tamriel navigation mesh."""

import argparse
import json
import math
from collections import defaultdict
from itertools import pairwise
from pathlib import Path

from helgen_wagon import WORLD, verify
from redbelly_navmesh import closest, collect, surface

SPACING = 800       # Between draught horses, leaving space behind the preceding wagon.
DRAWBAR = 365       # Horse origin to wagon origin.
ROAD_STEP = 80


def blend(a, b, t):
    return [x + (y - x) * t for x, y in zip(a, b)]


def xy_distance(a, b):
    return math.dist(a[:2], b[:2])


def round_corners(markers):
    yield markers[0]
    for previous, corner, following in zip(markers, markers[1:], markers[2:]):
        before = xy_distance(previous, corner)
        after = xy_distance(corner, following)
        radius = min(120, before / 4, after / 4)
        a = blend(corner, previous, radius / before)
        b = blend(corner, following, radius / after)
        for i in range(5):
            t = i / 4
            yield blend(blend(a, corner, t), blend(corner, b, t), t)
    yield markers[-1]


def road_surface(data):
    meshes = collect(data, exterior_bounds=(-25, -18, 2, 7), interiors=())
    triangles = surface(meshes, WORLD)[2].values()
    bins = defaultdict(list)
    for triangle in triangles:
        x, y, _ = zip(*triangle)
        for i in range(math.floor(min(x)/512), math.floor(max(x)/512)+1):
            for j in range(math.floor(min(y)/512), math.floor(max(y)/512)+1):
                bins[i, j].append(triangle)

    def project(point, max_gap):
        i, j = (math.floor(n/512) for n in point[:2])
        nearby = (tri for x in range(i-1, i+2) for y in range(j-1, j+2) for tri in bins[x, y])
        # Markers often hover above the road. Prefer the same XY on a nearby
        # walkable surface, then the nearest edge if a marker lies just outside it.
        candidates = [closest(point, tri) for tri in nearby]
        candidates = [q for q in candidates if abs(q[2]-point[2]) < 250]
        pos = min(candidates, key=lambda q: (round(xy_distance(q, point), 2), abs(q[2]-point[2])))
        if xy_distance(pos, point) > max_gap:
            raise ValueError(f"No walkable road within {max_gap} units of {point}: {pos}")
        return [round(x, 1) for x in pos]
    return project


def bake(data):
    wagons = verify(data)["wagons"]
    lead, rear = wagons
    markers = [rear["cart"]["position"], rear["horse"]["position"], lead["horse"]["position"]]
    # The next leg crosses HelgenGate01 and changes to the pre-siege town
    # layout. End this arrival on the approach, before that quest transition.
    patrol = [m for leg in lead["patrol"] for m in leg["markers"]]
    gate_approach = next(i for i, marker in enumerate(patrol) if marker["original"] == 0xBB975)
    markers.extend(m["position"] for m in patrol[:gate_approach+1])
    project = road_surface(data)
    points = []
    for a, b in pairwise(round_corners(markers)):
        count = math.ceil(xy_distance(a, b)/ROAD_STEP)
        for n in range(count):
            grounded = project(blend(a, b, n/count), 96)
            if not points or xy_distance(points[-1], grounded) > 1:
                points.append(grounded)
    points.append(project(markers[-1], 96))

    # Work back from the leading horse's final marker to the carts. Each
    # landing is grounded independently so riders can leave on either side.
    def behind_end(distance):
        for near, far in pairwise(reversed(points)):
            length = xy_distance(near, far)
            if distance <= length:
                return blend(near, far, distance/length)
            distance -= length
        raise ValueError("Road too short")

    landings = []
    for i in range(9):
        dist = DRAWBAR + i*SPACING
        center = behind_end(dist)
        ahead = behind_end(dist-60)
        back = behind_end(dist+60)
        yaw = math.atan2(ahead[0]-back[0], ahead[1]-back[1])
        spots = []
        for slot in range(4):
            side = (1 if slot % 2 == 0 else -1)*112
            along = 48 if slot < 2 else -48
            pos = [center[0]+side*math.cos(yaw)+along*math.sin(yaw),
                   center[1]-side*math.sin(yaw)+along*math.cos(yaw), center[2]]
            spots.append(project(pos, 70))
        landings.append(spots)
    return {"spacing": SPACING, "drawbar": DRAWBAR, "points": points, "landings": landings}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("data", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    road = bake(args.data)
    # Keep individual samples readable in review and stable across regenerations.
    rows = lambda values: ",\n".join("    "+json.dumps(row, separators=(",", ":")) for row in values)
    args.output.write_text('{"spacing":%d,"drawbar":%d,\n  "points":[\n%s\n  ],\n  "landings":[\n%s\n  ]}\n'
                           % (SPACING, DRAWBAR, rows(road["points"]), rows(road["landings"])), encoding="utf-8")
