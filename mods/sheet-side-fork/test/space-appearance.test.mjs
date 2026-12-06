import assert from "node:assert/strict";
import test from "node:test";
import { assignColors, displayNames, locationKey, pathOrder, recolorPath, shadeColor } from "../space-appearance.js";

const palette = ["cyan", "yellow", "blue"];
const space = (id, name = "github", named = false) => ({ id, name, named });

test("spaces at the same path share a color, including already-colored spaces", () => {
  const spaces = [space("first"), space("second"), space("other")];
  const keys = spaces.map((s, i) => locationKey(null, i < 2 ? "/repo" : "/other", s.id));
  assert.deepEqual(assignColors(spaces, keys, { first: "yellow", second: "blue", old: "cyan" }, palette),
    { first: "yellow", second: "yellow", old: "cyan", other: "blue" });
  assert.deepEqual(recolorPath(spaces, keys, { other: "blue" }, "second", "cyan"),
    { first: "cyan", second: "cyan", other: "blue" });
});

test("identical paths on separate machines are colored independently", () => {
  const spaces = [space("local"), space("remote/id"), space("same-local")];
  const keys = [
    locationKey(null, "/repo", "local"),
    locationKey("remote", "/repo", "remote/id"),
    locationKey(null, "/repo/", "same-local"),
  ];
  assert.deepEqual(assignColors(spaces, keys, {}, palette), { local: "cyan", "remote/id": "yellow", "same-local": "cyan" });
  assert.notEqual(locationKey(null, "", "unknown-a"), locationKey(null, "", "unknown-b"));
});

test("suffixes repeated default names from 2 without overwriting literal or manual names", () => {
  const spaces = [
    space("a"), space("b"), space("c"), space("literal", "github 2"),
    space("named", "My project", true), space("other", "My project"),
  ];
  assert.deepEqual([...displayNames(spaces).values()], [
    "github", "github 3", "github 4", "github 2", "My project", "My project 2",
  ]);
  assert.deepEqual([...displayNames([space("a"), space("b"), space("c")]).values()],
    ["github", "github 2", "github 3"]);
});

test("path order follows arrival rather than sidebar order, including after reopening", () => {
  const first = space("first");
  const second = space("second");
  const third = space("third");
  const start = pathOrder(new Map(), [first, second], ["/repo", "/repo"]);
  assert.deepEqual([...start.ranks], [["first", 0], ["second", 1]]);

  const restored = new Map(JSON.parse(JSON.stringify([...start.order])));
  const reordered = pathOrder(restored, [third, second, first], ["/repo", "/repo", "/repo"]);
  assert.deepEqual([...reordered.ranks], [["first", 0], ["second", 1], ["third", 2]]);
  assert.equal(pathOrder(reordered.order, [second, first, third], ["/repo", "/repo", "/repo"]).order, reordered.order);
});

test("a space joining a different directory takes the next shade there", () => {
  const a = space("a");
  const b = space("b");
  const c = space("c");
  const start = pathOrder(new Map(), [a, b, c], ["/one", "/two", "/one"]);
  const moved = pathOrder(start.order, [a, b, c], ["/two", "/two", "/one"]);
  assert.deepEqual([...moved.ranks], [["b", 0], ["c", 0], ["a", 1]]);
  const offline = pathOrder(moved.order, [a, c], ["/two", "/one"]);
  assert.equal(offline.order, moved.order);
  const closed = pathOrder(moved.order, [a, c], ["/two", "/one"], true);
  assert.equal(closed.order.has("b"), false);
});

test("uses three shades around the original color and keeps the third afterward", () => {
  const base = "#3f74d9";
  const shades = Array.from({ length: 8 }, (_, index) => shadeColor(base, index));
  assert.deepEqual(shades.slice(0, 3), ["#3766bf", base, "#5685de"]);
  assert.ok(shades.slice(2).every(shade => shade === shades[2]));
  assert.equal(shadeColor(base), base);
  assert.equal(shadeColor("ansi4", 1), "ansi4");
});

test("both shade variants stay close to the middle across the native palette", () => {
  const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  for (const base of ["#1b8a7e", "#c8653a", "#3f74d9", "#7461e0", "#2f8f55", "#c24f84"]) {
    const [dark, mid, light] = [0, 1, 2].map(rank => channels(shadeColor(base, rank)));
    const darkStep = Math.max(...mid.map((value, i) => value - dark[i]));
    const lightStep = Math.max(...mid.map((value, i) => light[i] - value));
    assert.ok(darkStep >= 15 && darkStep <= 30, base);
    assert.ok(lightStep >= 15 && lightStep <= 30, base);
  }
});
