// A "Hand off" button for a layout bar: opens the Handoff dialog for the
// focused space. It does no work of its own, so a hidden copy costs nothing.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, openOverlay, focused } from "herdr";

export default class HandoffButton extends View {
  render() {
    const t = theme();
    const ready = Boolean(focused()?.space);
    return h_flex()
      .size_full()
      .items_center()
      .justify_end()
      .pr(10)
      .bg(t.chrome)
      .child(
        h_flex()
          .id("handoff-button")
          .h(26)
          .px(10)
          .gap(6)
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(t.input)
          .bg(t.raised)
          .text_size(12.5)
          .text_color(t.foreground)
          .when(!ready, (el) => el.opacity(0.45))
          .when(ready, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => openOverlay({ mod: "handoff", kind: "dialog", width: 600 })))
          .child(svg("mods/workspace-chrome/server.svg").size(13).text_color(t.muted))
          .child("Hand off"),
      );
  }
}
