import { div, svg } from "gpui-kit";
import { checking, props, theme } from "herdr";
import { modIcon } from "../limits/ui/kit.js";
import { effectivePrefs } from "../limits/lib/prefs.js";
import { savedPrefs } from "../limits/actions.js";
import { checkGithubUpdate, githubUpdateState, loadGithubUpdateStatus } from "./github-update.js";
import { tr } from "./i18n.js";

// The bottom-left corner block: one button, shown by the layout only while
// GitHub has a newer Usage Monitor. A click installs it; Herdr reloads the mod.
export default class UpdateButtonController {
  init(_props, cx) {
    loadGithubUpdateStatus(cx);
    // Pick up the status the bar's background check writes.
    if (!checking()) cx.timer.every(5000, (next) => next.notify());
  }

  render(cx) {
    const t = theme();
    const s = tr(effectivePrefs(savedPrefs(), props()).language);
    const { busy, available } = githubUpdateState();
    const label = busy ? s("githubUpdateBusy") : s("githubUpdateButton");
    return div().size_full().flex().items_center().justify_center().border_t(1).border_color(t.border)
      .child(div().id("um-update-now").relative().size(24).rounded(6).flex().items_center().justify_center()
        .tooltip(label)
        .when(!busy, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover))
          .on_click((_e, clickCx) => checkGithubUpdate(clickCx, true)))
        .child(svg(modIcon(busy ? "refresh" : "update")).size(15).text_color(busy ? t.muted : t.accent))
        .when(available && !busy, (el) => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent))));
  }
}
