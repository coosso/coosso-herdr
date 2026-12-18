// The 7d timeline's scale and baseline when its weeks are on different plans.
import { test } from "node:test";
import assert from "node:assert/strict";
import { baselineRuns, timelineMax } from "../stats/plan-chart-math.js";

const week = (plan, actual, est, baseline = null) => ({ plan, actual, est, baseline });
const PLUS = [week("plus", 190, 200, 220), week("plus", 140, 340, 220), week("plus", 320, null, 220)];

test("with one plan the scale fits every estimate and the baseline", () => {
  assert.equal(timelineMax(PLUS), 340);
  assert.equal(timelineMax([week("plus", 10, null, 220)]), 220);
  assert.equal(timelineMax([]), 1);
});

test("one week on a far larger plan doesn't flatten the others", () => {
  assert.equal(timelineMax([...PLUS, week("prolite", 40, 2_150)]), 340);
  assert.equal(timelineMax([...PLUS, week("prolite", 800, 2_150)]), 1_000, "tokens really used fit, with room for the estimate above them");
  assert.equal(timelineMax([...PLUS, week("prolite", 2_000, 2_000)]), 2_000, "a used-up week has no estimate to make room for");
});

test("the scale follows the plan most weeks are on, the newer one in a tie", () => {
  const pro = week("prolite", 400, 2_150);
  assert.equal(timelineMax([PLUS[0], PLUS[1], pro, pro]), 2_150);
  assert.equal(timelineMax([...PLUS, pro, pro]), 500);
});

test("plans of a similar size share one scale", () => {
  assert.equal(timelineMax([...PLUS, week("team", 100, 500)]), 500);
});

test("the baseline runs only across its own plan's weeks", () => {
  assert.deepEqual(baselineRuns(PLUS), [{ plan: "plus", value: 220, from: 0, to: 3 }]);
  assert.deepEqual(baselineRuns([...PLUS, week("prolite", 40, 2_150)]), [{ plan: "plus", value: 220, from: 0, to: 3 }]);
  assert.deepEqual(baselineRuns([PLUS[0], week("prolite", 700, 2_000, 2_000), PLUS[1]]), [
    { plan: "plus", value: 220, from: 0, to: 1 },
    { plan: "prolite", value: 2_000, from: 1, to: 2 },
    { plan: "plus", value: 220, from: 2, to: 3 },
  ]);
  assert.deepEqual(baselineRuns([]), []);
});
