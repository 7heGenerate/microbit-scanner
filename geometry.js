export const AZ_BIN = 3;              // degrees; 120 bins x 7 layers = 840 points max
export const SENSOR_OFFSET_MM = 0;    // distance from rotation/tilt axis to the PING face

export const EL_BIN = 5;              // degrees between stored height layers

// From the micro:bit: "tilt,distance"
export function parseSensor(line) {
  const m = /^(-?\d{1,2}),(\d{1,4})$/.exec(line.trim());
  if (!m) return null;
  const e = Number(m[1]), d = Number(m[2]);
  if (Math.abs(e) > 30 || d > 3000) return null;
  return { e: Math.round(e / EL_BIN) * EL_BIN + 0, d };
}

// Platform angle at time t, from history [{t, deg}] (oldest first).
// Returns null if the hub data is missing or too old.
export function angleAt(history, t, maxGap = 400) {
  for (let i = history.length - 1; i >= 0; i--) {
    const a = history[i];
    if (a.t > t) continue;
    const b = history[i + 1];
    if (!b) return t - a.t <= maxGap ? a.deg : null;
    if (b.t - a.t > maxGap) return null;
    return a.deg + (b.deg - a.deg) * (t - a.t) / (b.t - a.t || 1);
  }
  return null;
}

export const wrap360 = deg => ((Math.round(deg) % 360) + 360) % 360;

export const binKey = p => `${p.e}_${Math.floor(p.a / AZ_BIN)}`;

// metres; y is up, azimuth 0 is "forward" (-z), 90 is right (+x)
export function toXYZ({ a, e, d }) {
  const r = (d + SENSOR_OFFSET_MM) / 1000;
  const az = a * Math.PI / 180, el = e * Math.PI / 180;
  return [r * Math.cos(el) * Math.sin(az), r * Math.sin(el), -r * Math.cos(el) * Math.cos(az)];
}
