// Ctrl-click on a path in a terminal opens it in the Files panel.
import { exec, run, setShared } from "herdr";

export const OPEN_REQUEST = "my-files.open";
// These have no text preview, so they keep opening in their usual app.
const NOT_TEXT = /\.(png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|xz|tar|7z|mp[34]|wav|ogg|mkv|mov|docx?|xlsx?|pptx?|odt|AppImage)$/i;

export async function handleLink({ link }) {
  const path = link.path;
  if (!path || NOT_TEXT.test(path)) return "pass";
  const folder = (await exec("test", ["-d", path])).code === 0;
  if (!folder && (await exec("test", ["-f", path])).code !== 0) return "pass";
  await run("layout.show", { id: "panel" });
  await run("layout.select", { stack: "panel-body", child: "files" });
  setShared(OPEN_REQUEST, { path, folder, at: Date.now() });
  return "handled";
}
