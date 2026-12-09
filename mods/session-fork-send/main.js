import { View, div } from "gpui-kit";
import { checking, closeOverlay, openOverlay, props } from "herdr";

// Mods can't import each other, so this opens a headless Session Fork runner
// directly without dimming the window, taking focus, or touching shared state.
export default class SessionForkSend extends View {
  init() {
    if (checking()) return;
    openOverlay({ mod: "session-fork", kind: "window", frame: "none", props: { run: { send: true } } });
    closeOverlay(props().overlay);
  }

  render() {
    return div().size(0);
  }
}
