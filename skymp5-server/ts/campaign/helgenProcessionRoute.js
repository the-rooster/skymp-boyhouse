"use strict";

// Rebuild the centerline and ground-checked dismount positions with
// misc/boyhouse/helgen_procession_road.py from the five original masters.
const {points, spacing, drawbar, landings} = require("./helgenProcessionRoad.json");
const speed = 155; // horizontal game units/second, including through turns
const ramp = 3;    // seconds to reach walking speed or come to rest
const degrees = 180/Math.PI;
const lengths = [0];
for (let i = 1; i < points.length; i++) {
  lengths.push(lengths[i-1] + Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]));
}
const end = lengths[lengths.length-1];

function positionAt(distance) {
  const d = Math.max(0, Math.min(end,distance));
  let lo = 0, hi = points.length-1;
  while (hi-lo > 1) {
    const mid = (lo+hi) >>> 1;
    if (lengths[mid] <= d) lo = mid;
    else hi = mid;
  }
  const t = (d-lengths[lo])/(lengths[hi]-lengths[lo]);
  return points[lo].map((value,i) => value + t*(points[hi][i]-value));
}

function poseAt(distance, cart) {
  const pos = positionAt(distance);
  // Axle spacing smooths corner headings and averages changes of road grade.
  const back = positionAt(distance-60), front = positionAt(distance+60);
  const dx = front[0]-back[0], dy = front[1]-back[1], dz = front[2]-back[2];
  const yaw = (Math.atan2(dx,dy)*degrees+360)%360;
  const pitch = cart ? -Math.atan2(dz,Math.hypot(dx,dy))*degrees : 0;
  return [pos,[pitch,0,yaw]];
}

function createProcessionRoute(cartCount) {
  if (!Number.isInteger(cartCount) || cartCount < 2 || cartCount > 9)
    throw Error("A Helgen procession needs two to nine wagons");
  // The tail starts on the road even when seven additional teams are needed.
  const first = drawbar + (cartCount-1)*spacing;
  const length = end-first;
  const duration = length/speed+ramp;
  const durationMs = Math.ceil(duration*1000);
  function frame(elapsedMs) {
    if (!Number.isFinite(elapsedMs)) throw Error("Invalid wagon clock");
    const seconds = Math.max(0,Math.min(duration,elapsedMs/1000));
    let distance;
    if (seconds < ramp) distance = speed*seconds*seconds/(2*ramp);
    else if (seconds > duration-ramp) distance = length-speed*(duration-seconds)**2/(2*ramp);
    else distance = speed*(seconds-ramp/2);
    const poses = [], horsePoses = [];
    for (let i = 0; i < cartCount; i++) {
      const horse = first+distance-i*spacing;
      horsePoses.push(poseAt(horse,false));
      poses.push(poseAt(horse-drawbar,true));
    }
    return {poses,horsePoses};
  }
  return {durationMs,frame};
}

const finalCarts = createProcessionRoute(9).frame(Number.MAX_SAFE_INTEGER).poses;
function landingAt(pose, slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot > 3) throw Error("Invalid wagon seat");
  const index = finalCarts.findIndex(([p]) => Math.hypot(...p.map((n,i) => n-pose[0][i])) < 2);
  if (index < 0) throw Error("Wagon has not reached a dismount point");
  return {cellOrWorldDesc:"3c:Skyrim.esm",pos:[...landings[index][slot]],rot:[0,0,pose[1][2]]};
}

module.exports = {createProcessionRoute,landingAt};
