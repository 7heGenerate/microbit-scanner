// Straightens the arcs a wide-beam ultrasonic sensor draws on flat walls.
// This is an ESTIMATE for display only. Stored readings are never changed.
export const FLAT = {
  BAND: 5,          // degrees of tilt handled together
  BIN: 2,           // degrees of spin per step
  MIN_ARC: 16,      // shorter arcs are left alone
  MAX_ARC: 80,      // longer arcs are left alone (not explained by one wall)
  MAX_GAP: 6,       // missing degrees allowed inside one arc
  TOL_MM: 40,       // how "same distance" an arc must be: this or TOL_PART
  TOL_PART: 0.03
};
const median = v => { const s = [...v].sort((x, y) => x - y); return s[s.length >> 1]; };
const tolerance = d => Math.max(FLAT.TOL_MM, d * FLAT.TOL_PART);

// points: [{a,e,d}]. Returns { points: same order with corrected d, walls: number of arcs flattened }
export function flattenWalls(points) {
  const bands = new Map();                       // band -> bin -> distances
  const where = p => [Math.round(p.e / FLAT.BAND), Math.floor(p.a / FLAT.BIN)];
  for (const p of points) {
    const [band, bin] = where(p);
    if (!bands.has(band)) bands.set(band, new Map());
    const bins = bands.get(band);
    if (!bins.has(bin)) bins.set(bin, []);
    bins.get(bin).push(p.d);
  }

  const fixes = new Map();                       // "band:bin" -> arc
  let walls = 0;
  const total = 360 / FLAT.BIN;
  for (const [band, bins] of bands) {
    const cells = [...bins].map(([bin, v]) => ({ bin, d: median(v) })).sort((x, y) => x.bin - y.bin);
    const joined = (x, y, ref) =>
      ((y.bin - x.bin + total) % total - 1) * FLAT.BIN <= FLAT.MAX_GAP &&
      Math.abs(y.d - ref) <= tolerance(ref);
    // start at a break, so an arc crossing 0 degrees stays in one piece
    const start = cells.findIndex((c, i) => {
      const before = cells[(i - 1 + cells.length) % cells.length];
      return !joined(before, c, before.d);
    });
    if (start < 0) continue;                     // one unbroken ring: leave it
    const ordered = [...cells.slice(start), ...cells.slice(0, start)];

    let run = [];
    const finish = () => {
      if (!run.length) return;
      const span = ((run.at(-1).bin - run[0].bin + total) % total + 1) * FLAT.BIN;
      if (span >= FLAT.MIN_ARC && span <= FLAT.MAX_ARC && run.length * FLAT.BIN >= span * 0.6) {
        walls++;
        const arc = {
          mid: run[0].bin * FLAT.BIN + span / 2, // straight-on direction of the wall
          d: median(run.map(c => c.d))
        };
        for (const c of run) fixes.set(`${band}:${c.bin}`, arc);
      }
      run = [];
    };
    for (const cell of ordered) {
      if (run.length && !joined(run.at(-1), cell, median(run.map(c => c.d)))) finish();
      run.push(cell);
    }
    finish();
  }

  const out = points.map(p => {
    const arc = fixes.get(where(p).join(':'));
    if (!arc || Math.abs(p.d - arc.d) > tolerance(arc.d)) return p;   // keep other objects
    const off = ((p.a - arc.mid + 540) % 360 - 180) * Math.PI / 180;
    return { ...p, d: p.d / Math.cos(off) };
  });
  return { points: out, walls };
}
