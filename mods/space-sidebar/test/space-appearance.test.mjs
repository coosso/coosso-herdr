import assert from "node:assert/strict";
import test from "node:test";
import { assignColors, displayNames, locationKey, setPathValue } from "../space-appearance.js";

const space = (id, name = "github", named = false) => ({ id, name, named });

test("spaces at the same path get exactly the same color", () => {
  const spaces = [space("a"), space("b"), space("c"), space("remote/d")];
  const keys = [
    locationKey(null, "/project", "a"),
    locationKey(null, "/project/", "b"),
    locationKey(null, "/other", "c"),
    locationKey("remote", "/project", "remote/d"),
  ];
  const colors = assignColors(spaces, keys, { a: "yellow", b: "blue" }, ["cyan", "yellow", "blue"]);
  assert.deepEqual(colors, { a: "yellow", b: "yellow", c: "cyan", "remote/d": "blue" });
  assert.deepEqual(setPathValue(spaces, keys, colors, "b", "blue"),
    { a: "blue", b: "blue", c: "cyan", "remote/d": "blue" });
});

test("new paths use spare colors before the least-used nonadjacent color", () => {
  const spaces = ["left", "new", "right", "one", "two", "three"].map(id => space(id));
  const keys = spaces.map(({ id }) => locationKey(null, `/${id}`, id));
  const palette = ["cyan", "yellow", "blue", "green"];
  const stored = { left: "cyan", right: "yellow", one: "blue", two: "blue" };
  assert.equal(assignColors(spaces.slice(0, 5), keys.slice(0, 5), stored, palette).new, "green");

  const full = { ...stored, three: "green" };
  assert.deepEqual(assignColors(spaces, keys, full, palette), { ...full, new: "green" });
});

test("the default home mark counts as an in-use neighbor", () => {
  const spaces = [space("home", "~"), space("new")];
  const keys = [locationKey(null, "/home", "home"), locationKey(null, "/project", "new")];
  assert.deepEqual(assignColors(spaces, keys, {}, ["cyan", "yellow"]), { new: "yellow" });
});

test("moving to a new path reassigns the color even if the old one became free", () => {
  const spaces = [space("moving")];
  const previousPaths = { moving: locationKey(null, "/old", "moving") };
  const newPath = locationKey(null, "/new", "moving");
  assert.deepEqual(assignColors(spaces, [newPath], { moving: "cyan" }, ["cyan", "yellow"], previousPaths),
    { moving: "yellow" });
});

test("moving into an existing path uses that path's color regardless of sidebar order", () => {
  const spaces = [space("moving"), space("existing")];
  const destination = locationKey(null, "/existing", "existing");
  const previousPaths = { moving: locationKey(null, "/old", "moving"), existing: destination };
  const colors = assignColors(spaces, [destination, destination],
    { moving: "cyan", existing: "yellow" }, ["cyan", "yellow"], previousPaths);
  assert.deepEqual(colors, { moving: "yellow", existing: "yellow" });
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
