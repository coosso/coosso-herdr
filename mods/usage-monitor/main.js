import { View } from "gpui-kit";
import { props } from "herdr";
import LimitsController from "./limits/controller.js";
import StatsController from "./stats/controller.js";
import UpdateButtonController from "./shared/update-button.js";

// Single mod entry point supporting two runtime surfaces:
// - default ("bar"): bottom status bar + Limits | Stats hover card
// - "tab" (also accepts "stats" / "settings" and legacy "insights"):
//   unified Usage Monitor tab housing both the dashboard and unified Settings.
// - part "update": the one-click update button in the bottom-left corner.
export default class UsageMonitor extends View {
  init(initProps, cx) {
    const p = initProps ?? props();
    const isTab = p?.mode === "tab" || p?.mode === "stats" || p?.mode === "settings" || p?.mode === "insights";
    this.delegate = p?.part === "update" ? new UpdateButtonController()
      : isTab ? new StatsController() : new LimitsController();
    return this.delegate.init(p, cx);
  }

  render(cx) {
    return this.delegate.render(cx);
  }

  close(cx) {
    return typeof this.delegate?.close === "function" ? this.delegate.close(cx) : undefined;
  }
}
