"""Generate Redbelly smoke waypoints from the installed masters' NAVM triangle connections."""

import argparse
import heapq
import json
import math
import struct
from itertools import pairwise
from pathlib import Path

from quest_formats import plugin_records

HOUSE, MINE, WORLD = 79958, 0x1382E, 0x3C
MASTERS = [
    "Skyrim.esm",
    "Update.esm",
    "Dawnguard.esm",
    "HearthFires.esm",
    "Dragonborn.esm",
]
SPIDERS = [
    [440, -815, -305],
    [269, 654, 84],
    [688, -672, -1023],
    [606, -172, -1014],
    [505, 223, -637],
    [-804, -312, 78],
]
ROUTES = {
    "house-out": (HOUSE, [[1190, -59, 240], [1280.19, -383.9, 240]]),
    "street-out": (
        WORLD,
        [[161923.09, -61445.38, 7489.88], [160122.56, -60755.11, 7587.51]],
    ),
    "mine": (MINE, [[1521.4, -340.57, 217.8], *SPIDERS, [2178.7, -304.36, 486.15]]),
    "street-back": (
        WORLD,
        [[160720.89, -60713.31, 7526.7], [161894.94, -61517.12, 7489.88]],
    ),
    "house-back": (HOUSE, [[1282.48, -336.2, 240], [1190, -59, 240]]),
}


def collect(data, *, exterior_bounds=(-17, -14, 38, 40), interiors=(HOUSE, MINE)):
    # The TES5 NVNM layout is documented in TES5Edit Core/wbDefinitionsTES5.pas.
    meshes = {}
    for name in MASTERS:
        p = data / name
        with p.open("rb") as f:
            for typ, flags, key, fields, groups in plugin_records(
                f, p.stat().st_size, extra_types=[b"NAVM"]
            ):
                if typ == "TES4":
                    masters = [
                        v.rstrip(b"\0").decode() for k, v in fields if k == b"MAST"
                    ] + [name]
                if typ != "NAVM":
                    continue

                def resolve(raw, masters=masters):
                    return (MASTERS.index(masters[raw >> 24]) << 24) | (raw & 0xFFFFFF)

                key = resolve(key)
                meshes.pop(key, None)
                if flags & 0x20:
                    continue
                raw = dict(fields)[b"NVNM"]
                _, _, world, cell, count = struct.unpack_from("<5I", raw)
                world = resolve(world) if world else 0
                if world:
                    grid = struct.unpack_from("<hh", raw, 12)
                    south, north, west, east = exterior_bounds
                    if world != WORLD or not (south <= grid[0] <= north and west <= grid[1] <= east):
                        continue
                elif resolve(cell) not in interiors:
                    continue
                pos = 20

                def rows(fmt, n, raw=raw):
                    nonlocal pos
                    st = struct.Struct(fmt)
                    end = pos + n * st.size
                    out = list(st.iter_unpack(raw[pos:end]))
                    pos = end
                    return out

                verts = rows("<3f", count)
                tris = rows("<6h2H", rows("<I", 1)[0][0])
                links = rows("<IIh", rows("<I", 1)[0][0])
                meshes[key] = (
                    world or resolve(cell),
                    verts,
                    tris,
                    [(resolve(other), idx) for _, other, idx in links],
                )
    return meshes


def surface(meshes, cell):
    graph, points, triangles = {}, {}, {}
    for key, (space, verts, tris, links) in meshes.items():
        if space != cell:
            continue
        for i, tri in enumerate(tris):
            if tri[6] & 8:
                continue
            vs = [verts[n] for n in tri[:3]]
            # Midpoints of common edges keep each segment on its triangle.
            center = tuple(sum(a) / 3 for a in zip(*vs))
            graph[key, i] = {}
            points[key, i] = center
            triangles[key, i] = vs
            for j, edge in enumerate(tri[3:6]):
                if edge < 0:
                    continue
                other = links[edge] if tri[6] & (1 << j) else (key, edge)
                graph[key, i][other] = tuple(
                    (a + b) / 2 for a, b in zip(vs[j], vs[(j + 1) % 3])
                )
    return graph, points, triangles


def closest(point, triangle):
    # Project onto the walkable face at the requested XY if possible.
    a, b, c = triangle
    x, y = point[:2]
    den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
    if abs(den) > 1e-9:
        u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / den
        v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / den
        if u >= 0 and v >= 0 and u + v <= 1:
            return (x, y, u * a[2] + v * b[2] + (1 - u - v) * c[2])
    candidates = []
    for a, b in zip(triangle, triangle[1:] + triangle[:1]):
        direction = [y - x for x, y in zip(a, b)]
        length = sum(v * v for v in direction)
        t = (
            sum((x - y) * v for x, y, v in zip(point, a, direction)) / length
            if length
            else 0
        )
        candidates.append(
            tuple(x + max(0, min(1, t)) * v for x, v in zip(a, direction))
        )
    return min(candidates, key=lambda q: math.dist(q, point))


def path(graph, points, triangles, start, goal):
    first = min(points, key=lambda k: math.dist(start, closest(start, triangles[k])))
    # Find a reachable triangle close enough to perform the interaction.
    pending = [(0, first)]
    cost = {first: 0}
    parent = {}
    while pending:
        total, at = heapq.heappop(pending)
        if cost[at] != total:
            continue
        for other, portal in graph[at].items():
            if other not in graph or at not in graph[other]:
                continue
            if math.dist(portal, graph[other][at]) > 8:
                continue
            dist = (
                total + math.dist(points[at], portal) + math.dist(portal, points[other])
            )
            if dist < cost.get(other, math.inf):
                parent[other] = at
                cost[other] = dist
                heapq.heappush(pending, (dist, other))
    last = min(cost, key=lambda k: math.dist(goal, closest(goal, triangles[k])))
    ids = [last]
    while ids[-1] != first:
        ids.append(parent[ids[-1]])
    ids.reverse()
    return [
        closest(start, triangles[first]),
        *[graph[a][b] for a, b in pairwise(ids)],
        closest(goal, triangles[last]),
    ]


def main(data):
    meshes = collect(data)
    routes = {}
    for name, (cell, targets) in ROUTES.items():
        graph, points, triangles = surface(meshes, cell)
        legs = []
        start = targets[0]
        for goal in targets[1:]:
            leg = path(graph, points, triangles, start, goal)
            approach = 15 if name == "house-back" else 128
            if math.dist(start, leg[0]) > 96 or math.dist(leg[-1], goal) > approach:
                raise ValueError(
                    f"{name} failed to reach {goal} on a connected navigation mesh"
                )
            leg = [[round(x, 4) for x in point] for point in leg]
            legs.append(leg)
            start = leg[-1]
        routes[name] = legs
    return routes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.write_text(json.dumps(main(args.data)), encoding="utf-8")
