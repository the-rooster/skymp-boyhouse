"use strict";

// Winning ACHR groups identify the interior CELL or exterior WRLD. Persistent
// exterior actors can be stored under a different CELL from their position.
function sceneCellKey({ cellId, worldOrCellId, pos }) {
  for (const id of [cellId, worldOrCellId]) {
    if (!Number.isInteger(id) || id <= 0 || id >= 0xff000000)
      throw Error("Expected an original scene placement form ID");
  }
  if (!Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite))
    throw Error("Expected finite original scene placement coordinates");
  if (cellId === worldOrCellId) return "i:" + worldOrCellId;
  const x = Math.floor(pos[0] / 4096), y = Math.floor(pos[1] / 4096);
  return `e:${worldOrCellId}:${x}:${y}`;
}

module.exports = { sceneCellKey };
