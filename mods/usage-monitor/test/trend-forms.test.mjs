import { test } from "node:test";
import assert from "node:assert/strict";
import { activityLevel, recentChange } from "../stats/trend-forms-math.js";

test("recent change compares the last quarter with the span before it", () => {
  assert.equal(recentChange([1, 1, 1, 1, 2, 2, 3, 3]), 0.5);
  assert.equal(recentChange([1, 1, 1, 1, 4, 4, 1, 1]), -0.75);
  assert.equal(recentChange([5, 0, 0, 0, 0, 0, 0, 2]), Infinity);
  assert.equal(recentChange([5, 5, 0, 0]), null);
  assert.equal(recentChange([3]), null);
});

test("activity levels: none for zero, top step for the busiest cell", () => {
  assert.equal(activityLevel(0, 100), -1);
  assert.equal(activityLevel(5, 0), -1);
  assert.equal(activityLevel(100, 100), 4);
  assert.equal(activityLevel(1, 100), 0);
  assert.ok(activityLevel(30, 100) > activityLevel(5, 100));
});
