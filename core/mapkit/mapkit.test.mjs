import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { mapHeight, mapFrame, mapTerrain, mapRibbon, mapBuildings, findWays, wayLength, pointAlong } from "./mapkit.js";

const bundle = {
  slug: "t", origin: [0, 0], half_m: 100,
  heights: { w: 3, h: 3, dm: [0, 0, 0, 100, 100, 100, 200, 200, 200] }, // north row 0 m, south row 20 m
  roads: [{ kind: "primary", name: "Perú", pts: [[-50, 0], [50, 0]] }],
  waterways: [{ kind: "drain", name: "Desagüe", underground: true, pts: [[0, -100], [0, 100]] }],
  coast: [], water: [], marks: { bank: [0, 0] },
  buildings: [{ h: 10, pts: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]] }],
};

test("mapHeight is bilinear over the grid, north row first", () => {
  assert.equal(mapHeight(bundle, 0, -100), 0);
  assert.equal(mapHeight(bundle, 0, 0), 10);
  assert.equal(mapHeight(bundle, 0, 50), 15);
  assert.equal(mapHeight(bundle, 0, 500), 20); // clamps outside
});

test("mapFrame maps metres to scene units with height exaggeration", () => {
  const f = mapFrame(bundle, { span: 20, exaggeration: 2, center: [0, 0] });
  assert.equal(f.k, 0.1);
  assert.deepEqual(f.toScene(50, -50, 5).map((v) => +v.toFixed(3)), [5, 1, -5]);
  assert.deepEqual(f.fromScene(5, -5).map((v) => +v.toFixed(3)), [50, -50]);
});

test("mapTerrain lifts each vertex to the real height", () => {
  const f = mapFrame(bundle, { span: 20, exaggeration: 1 });
  const g = mapTerrain(THREE, bundle, f, { segments: 4 });
  const p = g.attributes.position;
  let south = -Infinity;
  for (let i = 0; i < p.count; i++) if (p.getZ(i) > 9.9) south = Math.max(south, p.getY(i));
  assert.ok(Math.abs(south - 2) < 1e-6, `south edge at ${south}`);
  assert.ok(g.attributes.height, "keeps metres for colouring");
});

test("findWays and pointAlong walk a named drain", () => {
  const [drain] = findWays(bundle, "waterways", "Desagüe");
  assert.equal(wayLength(drain.pts), 200);
  assert.deepEqual(pointAlong(drain.pts, 0.25), [0, -50]);
});

test("mapRibbon follows terrain and mapBuildings extrudes footprints", () => {
  const f = mapFrame(bundle, { span: 20, exaggeration: 1 });
  const r = mapRibbon(THREE, bundle, f, bundle.roads[0].pts, { width: 1, lift: 0.01 });
  assert.equal(r.attributes.position.count, 4);
  const b = mapBuildings(THREE, bundle, f, {});
  assert.ok(b.attributes.position.count >= 4 * 4 + 4);
  let top = -Infinity;
  for (let i = 0; i < b.attributes.position.count; i++) top = Math.max(top, b.attributes.position.getY(i));
  assert.ok(top > 1.9, `roof at ${top}`); // ground 10-10.5 m + 10 m, x0.1
});
