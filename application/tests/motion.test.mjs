import test from "node:test";
import assert from "node:assert/strict";
import { petalCount, petalPose } from "../web/motion.js";
test("decorative motion limits work by viewport and uses fewer petals around controls", () => {
  assert.equal(petalCount(0, 400, false), 0);
  assert.ok(petalCount(390, 844, true) < petalCount(390, 844, false));
  assert.ok(petalCount(6000, 3000, false) <= 96);
  const particle = {
    x: 0.5,
    y: 0.7,
    z: 0.6,
    phase: 1,
    size: 10,
    speed: 25,
    wind: 9,
    wave: 20,
    spin: 0.5,
    flip: 0.8,
  };
  for (const t of [0, 1, 90000]) {
    const p = petalPose(particle, t, 390, 844, 1);
    assert.ok(p.x >= -70 && p.x <= 460);
    assert.ok(p.y >= -48 && p.y <= 892);
    assert.ok(p.fold >= 0.18 && p.fold <= 1);
  }
});
