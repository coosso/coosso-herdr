import { View } from "gpui-kit";
import { props } from "herdr";
import InsightsController from "./insights/controller.js";
import LimitsController from "./limits/controller.js";

// Single mod entry point supporting two runtime surfaces:
// - default ("bar"): bottom status bar + Limits | Insights hover card
// - "tab" (also accepts legacy "insights" / "settings"): unified Usage & Insights tab
//   housing both the Dashboard and the unified Settings screen.
export default class UsageInsights extends View {
  init(initProps, cx) {
    const p = initProps ?? props();
    const isTab = p?.mode === "tab" || p?.mode === "insights" || p?.mode === "settings";
    this.delegate = isTab ? new InsightsController() : new LimitsController();
    return this.delegate.init(p, cx);
  }

  render(cx) {
    return this.delegate.render(cx);
  }

  close(cx) {
    return typeof this.delegate?.close === "function" ? this.delegate.close(cx) : undefined;
  }
}
