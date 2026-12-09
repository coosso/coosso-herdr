import { View, div } from "gpui-kit";
import { checking } from "herdr";
import { start, tick } from "./state.js";

export default class LayoutUpdater extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async next => {
      await start();
      tick(next);
    });
    cx.timer.every(1000, next => tick(next));
  }

  render() {
    return div();
  }
}
