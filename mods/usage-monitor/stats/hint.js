// Hover labels the dashboard draws itself, in place of the window's tooltips.
//
// The window's tooltip layer takes wheel and trackpad scrolling while a label
// is up: once a label appeared under a resting pointer, the page stopped
// scrolling until the pointer moved. Logging showed the wheel events stop
// reaching the page the moment a label shows, and reach it all the way down
// with every label switched off.
//
// `.hint(text)` takes `.tooltip(text)`'s place in the dashboard. The label is
// an ordinary element of the page, drawn beside the pointer with no handlers
// of its own, so the wheel passes through it to the scroll area. It shows as
// the pointer moves onto the element, hides when the pointer leaves or the
// page scrolls, and the page renders once per change of label, never per
// pointer move. Only the dashboard view under the pointer (the host) draws it.
import { div } from "gpui-kit";

const QUIET_MS = 350;
const state = { host: null, text: null, x: 0, y: 0, root: null, quietUntil: 0 };

function show(text, event, cx) {
  if (!state.host || state.text === text || Date.now() < state.quietUntil) return;
  state.text = text;
  state.x = event.position.x;
  state.y = event.position.y;
  cx.notify();
}

function hide(text, cx) {
  if (state.text !== text) return;
  state.text = null;
  cx.notify();
}

/** Adds `.hint(text)` to this mod's elements (they share one prototype). */
export function installHint() {
  const proto = Object.getPrototypeOf(div());
  // Only a real element prototype (a test double's plain object is left alone).
  if (!proto || proto === Object.prototype || typeof proto.tooltip !== "function" || typeof proto.hint === "function") return;
  proto.hint = function hint(text) {
    if (text == null || text === "") return this;
    const label = String(text);
    return this
      .on_mouse_move((event, cx) => show(label, event, cx))
      .on_hover((hovered, cx) => { if (!hovered) hide(label, cx); });
  };
}

// Installed on import, so every file that calls `.hint` only has to import this.
installHint();

/**
 * Makes `root` (the view's outermost element) the place labels are drawn for
 * `view`: it tracks the pointer entering and leaving, its own bounds, and
 * hides the label while the page scrolls.
 */
export function hintHost(root, view) {
  return root.relative()
    .on_hover((hovered, cx) => {
      if (hovered) {
        state.host = view;
      } else if (state.host === view) {
        state.host = null;
        if (state.text) {
          state.text = null;
          cx.notify();
        }
      }
    })
    .on_mouse_move((event) => {
      if (state.host === view) state.root = event.bounds;
    })
    .on_scroll_wheel((_event, cx) => {
      state.quietUntil = Date.now() + QUIET_MS;
      if (state.text) {
        state.text = null;
        cx.notify();
      }
    });
}

/** The label for `view`, or null: the last child of its hint host. */
export function hintLayer(view, c, { zoom = 1, textSize = 12 } = {}) {
  const root = state.root;
  if (state.host !== view || !state.text || !root) return null;
  const x = (state.x - root.x) / zoom;
  const y = (state.y - root.y) / zoom;
  const w = root.width / zoom;
  const h = root.height / zoom;
  const label = div().absolute().max_w(360).px(8).py(5).rounded(6)
    .bg(c.popover).border_1().border_color(c.border).shadow_md()
    .text_size(textSize).text_color(c.text)
    .children(state.text.split("\n").map((line) => div().whitespace_nowrap().child(line)));
  const placedX = x < w * 0.62 ? label.left(x + 14) : label.right(Math.max(0, w - x + 14));
  return y < h * 0.7 ? placedX.top(y + 18) : placedX.bottom(Math.max(0, h - y + 12));
}

/** Forgets everything; for tests. */
export function resetHints() {
  Object.assign(state, { host: null, text: null, x: 0, y: 0, root: null, quietUntil: 0 });
}
