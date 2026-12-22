/**
 * explainer-video · core/mapkit/mapkit.js
 * Real places for map templates. Reads a map bundle (local metres: x east, z = -north; a north-first height
 * grid; roads, waterways, coast, water, buildings, marks — see YT-Shorts studio/map_bundle.py) and builds
 * three.js geometry in a template's own scene units, so a template keeps its look and gains a true place.
 *
 * THREE is passed in, never imported, so the kit works with any template's three build. Pure functions of the
 * bundle: deterministic, no clocks, no randomness.
 */

export async function loadMap(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mapkit: ${url} ${res.status}`);
  return res.json();
}

/** Height in metres at local (x, z), bilinear over the grid, clamped at the edges. */
export function mapHeight(bundle, x, z) {
  const { w, h, dm } = bundle.heights, half = bundle.half_m;
  const u = Math.min(Math.max((x + half) / (2 * half), 0), 1) * (w - 1);
  const v = Math.min(Math.max((z + half) / (2 * half), 0), 1) * (h - 1);
  const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const ax = u - x0, ay = v - y0, at = (i, j) => dm[j * w + i] / 10;
  const top = at(x0, y0) * (1 - ax) + at(x1, y0) * ax;
  const bot = at(x0, y1) * (1 - ax) + at(x1, y1) * ax;
  return top * (1 - ay) + bot * ay;
}

/**
 * How the place sits in the scene: `span` scene units across the bundle's full width, centred on `center`
 * (local metres), heights times `exaggeration` (flat towns need 3-6x to read on a phone).
 */
export function mapFrame(bundle, { span = 48, exaggeration = 3, center = [0, 0] } = {}) {
  const k = span / (2 * bundle.half_m);
  const [cx, cz] = center;
  return {
    k, exaggeration, center,
    toScene: (x, z, hM = 0) => [(x - cx) * k, hM * k * exaggeration, (z - cz) * k],
    fromScene: (sx, sz) => [sx / k + cx, sz / k + cz],
    groundY(bundle_, x, z) { return mapHeight(bundle_, x, z) * k * exaggeration; },
  };
}

/** Terrain plane (width x depth scene units, default the whole bundle) lifted to real heights; `height` = metres. */
export function mapTerrain(THREE, bundle, frame, { segments = 256, width, depth, segX, segZ } = {}) {
  const W = width ?? 2 * bundle.half_m * frame.k, D = depth ?? W;
  const g = new THREE.PlaneGeometry(W, D, segX ?? segments, segZ ?? segments).rotateX(-Math.PI / 2);
  const p = g.attributes.position, metres = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const [x, z] = frame.fromScene(p.getX(i), p.getZ(i));
    const hM = mapHeight(bundle, x, z);
    metres[i] = hM;
    p.setY(i, hM * frame.k * frame.exaggeration);
  }
  g.setAttribute("height", new THREE.BufferAttribute(metres, 1));
  g.computeVertexNormals();
  return g;
}

/** Ways of a layer by name (exact) or, if `name` is omitted, by `kind`. */
export function findWays(bundle, layer, name, kind) {
  return (bundle[layer] || []).filter((w) => (name == null || w.name === name) && (kind == null || w.kind === kind));
}

export function wayLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

/** The point a fraction f (0..1) of the way along a polyline, by length. */
export function pointAlong(pts, f) {
  let want = Math.min(Math.max(f, 0), 1) * wayLength(pts);
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i], seg = Math.hypot(bx - ax, bz - az);
    if (want <= seg || i === pts.length - 1) {
      const t = seg ? Math.min(want / seg, 1) : 0;
      return [ax + (bx - ax) * t, az + (bz - az) * t];
    }
    want -= seg;
  }
  return pts[0].slice();
}

/** A flat ribbon `width` scene units wide along a polyline, `lift` above the terrain (roads, drains, routes). */
export function mapRibbon(THREE, bundle, frame, pts, { width = 0.08, lift = 0.01, depth = 0 } = {}) {
  const n = pts.length, pos = new Float32Array(n * 6), along = new Float32Array(n * 2), idx = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, n - 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    if (i) run += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const [sx, sy, sz] = frame.toScene(pts[i][0], pts[i][1], mapHeight(bundle, pts[i][0], pts[i][1]));
    const ox = -dz * width / 2, oz = dx * width / 2, y = sy + lift - depth;
    pos.set([sx + ox, y, sz + oz, sx - ox, y, sz - oz], i * 6);
    along[i * 2] = along[i * 2 + 1] = run;
    if (i) idx.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("along", new THREE.BufferAttribute(along, 1)); // metres from the start, for draw-on reveals
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Every building footprint extruded to its height (walls + flat roof), sitting on the terrain's lowest point
 * under it. `exaggeration` is for building heights alone (default 1: true heights beside exaggerated ground).
 * `filter(b, i)` keeps a subset (e.g. within a radius of the subject).
 */
export function mapBuildings(THREE, bundle, frame, { exaggeration = 1, filter = null } = {}) {
  const pos = [], idx = [];
  const k = frame.k;
  bundle.buildings.forEach((b, bi) => {
    if (filter && !filter(b, bi)) return;
    let pts = b.pts;
    if (pts.length > 1 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1]) pts = pts.slice(0, -1);
    if (pts.length < 3) return;
    const ground = Math.min(...pts.map(([x, z]) => mapHeight(bundle, x, z)));
    const y0 = ground * k * frame.exaggeration, y1 = y0 + b.h * k * exaggeration;
    const sc = pts.map(([x, z]) => frame.toScene(x, z, 0));
    for (let i = 0; i < sc.length; i++) {
      const a = sc[i], c = sc[(i + 1) % sc.length], base = pos.length / 3;
      pos.push(a[0], y0, a[2], c[0], y0, c[2], c[0], y1, c[2], a[0], y1, a[2]);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const base = pos.length / 3;
    const tris = THREE.ShapeUtils.triangulateShape(sc.map((p) => new THREE.Vector2(p[0], -p[2])), []);
    sc.forEach((p) => pos.push(p[0], y1, p[2]));
    tris.forEach(([a, b2, c]) => idx.push(base + a, base + c, base + b2));
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
