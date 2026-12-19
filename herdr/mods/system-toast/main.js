// Hands Herdr's notifications to the desktop instead of drawing them: notify-send on Linux
// (with a click action), osascript on macOS (no click action: it cannot report a click).
// Chosen by `"toast": "system-toast"` at the root of a layout.

import { View, div } from "gpui-kit";
import { props, closeOverlay, exec, checking } from "herdr";

// $1 title, $2 body, $3 icon, $4 command to run on click, $5 its JSON args.
const SCRIPT = `
exec >/dev/null 2>&1
if command -v notify-send >/dev/null; then
  choice=$(notify-send --app-name=Herdr --icon="$3" --hint=string:desktop-entry:herdr-app \\
    \${4:+--action=default=Open} -- "$1" "$2")
  if [ "$choice" = default ]; then
    herdr-app do "$4" "$5"
    # Wayland: Herdr cannot raise itself, so ask COSMIC (tool is optional).
    [ -x "$HOME/.local/bin/cosmic-activate" ] && "$HOME/.local/bin/cosmic-activate" herdr-app
  fi
else
  osascript -e 'on run argv' -e 'display notification (item 2 of argv) with title (item 1 of argv)' -e 'end run' -- "$1" "$2"
fi
`;

// notify-send waits for a click, which outlives this overlay, so the script runs detached:
// setsid where it exists (Linux), else nohup in the background (macOS has no setsid).
const DETACH = 'if command -v setsid >/dev/null 2>&1; then setsid -f "$@"; else nohup "$@" >/dev/null 2>&1 & fi';

export default class SystemToast extends View {
  init(_props, cx) {
    if (checking()) return;
    const p = props() ?? {};
    cx.spawn(async () => {
      await exec("sh", [
        "-c", DETACH, "sh",
        "sh", "-c", SCRIPT,
        "sh", p.title ?? "Herdr", p.body ?? "",
        p.icon?.startsWith("/") ? p.icon : "herdr-app",
        p.action?.name ?? "", JSON.stringify(p.action?.args ?? {}),
      ]);
    });
    closeOverlay(p.overlay);
  }

  render() {
    return div();
  }
}
