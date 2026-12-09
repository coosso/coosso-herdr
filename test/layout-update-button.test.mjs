import assert from "node:assert/strict";
import test from "node:test";
import { indicator, updateOutcome } from "../mods/layout-updater/model.mjs";

const available = { status: "available", remoteRevision: "revision" };

test("only an available update or manual installation shows the footer icon", () => {
  assert.equal(indicator({ status: "current" }, "check"), null);
  assert.equal(indicator({ ...available, installedRevision: "revision" }), null);
  assert.deepEqual(indicator(available, "check"), { revision: "revision", installing: false });
  assert.deepEqual(indicator(available, "update"), { revision: "revision", installing: true });
});

test("manual completion hides the icon and requests a success notification", () => {
  const result = updateOutcome(available, { status: "updated" }, "update");
  assert.equal(indicator(result.status), null);
  assert.equal(result.notice, "success");
  assert.equal(updateOutcome(available, { status: "current" }, "check").notice, null);
});

test("a failed installation leaves the icon available for retry", () => {
  const result = updateOutcome(available, { status: "validation-failed" }, "update");
  assert.deepEqual(indicator(result.status), { revision: "revision", installing: false });
  assert.equal(result.notice, "error");
});

test("manual checks show loading and report the result without starting an installation", () => {
  assert.deepEqual(indicator(null, "check", true), { checking: true });
  assert.equal(updateOutcome(null, { status: "current" }, "check", true).notice, "current");
  assert.deepEqual(updateOutcome(null, available, "check", true), { status: available, notice: null });
  assert.equal(updateOutcome(null, { status: "failed" }, "check", true).notice, "check-error");
});
