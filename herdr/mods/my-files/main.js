// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, ScrollHandle, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, shared } from "herdr";
import { OPEN_REQUEST } from "./link.js";
import { MAX_HITS, buildIndex, searchIndex, removeIndex } from "./search.js";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => path.startsWith("/") ? path : `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
const HIDE_DOTFILES = "hideDotfiles";
const WRAP_LINES = "wrapLines";
const ZOOM = "zoom", ZOOM_STEP = 0.1, ZOOM_MIN = 0.7, ZOOM_MAX = 2;
const INDEX_MAX_AGE = 60000;
const REQUEST_MAX_AGE = 10000; // Shared state survives restarts; an old click must not reopen.

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.scroll = ScrollHandle.new(); // keeps the list's place while a file preview replaces it
    this.zoom = Number(localStorage.getItem(ZOOM)) || 1;
    this.wrap = localStorage.getItem(WRAP_LINES) === "true";
    this.hideDotfiles = localStorage.getItem(HIDE_DOTFILES) === "true";
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.initSearch();
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  initSearch() {
    this.indexName = `index-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    this.index = null;
    this.query = ""; this.closed = null; this.revealed = null; this.hits = null; this.hit = 0; this.searchError = null; this.searchId = 0;
    this.hitScroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Find a file or folder…" });
    this.input.on("change", (_e, cx) => this.search(this.input.value(), cx));
    this.input.on("submit", (_e, cx) => this.openHit(this.hit, cx));
  }

  search(query, cx) {
    const id = ++this.searchId, context = this.context;
    this.query = query; this.hit = 0; this.searchError = null;
    if (!query) this.hits = null;
    cx.notify();
    if (!query || !context?.cwd) return;
    const latest = () => id === this.searchId && this.context === context;
    cx.spawn(async cx => {
      try {
        await cx.sleep(150); // Wait for a pause in typing.
        if (!latest()) return;
        await this.ensureIndex(context, cx);
        if (!latest()) return;
        const hits = await searchIndex(this.indexName, query, context);
        if (latest()) { this.hits = hits; this.hitScroll.scroll_to_item(0); }
      } catch (e) {
        if (latest()) { this.hits = []; this.searchError = String(e); }
      }
      cx.notify();
    });
  }

  // One listing at a time: they all write the same file.
  async ensureIndex(context, cx) {
    const key = JSON.stringify([context.on, context.cwd, !this.hideDotfiles]);
    while (this.index && !this.index.done) await cx.sleep(50);
    if (this.index?.key === key && !this.index.error && Date.now() - this.index.built < INDEX_MAX_AGE) return;
    const index = { key, on: context.on, done: false };
    this.index = index;
    cx.notify();
    try {
      await buildIndex(this.indexName, { root: context.cwd, on: context.on, hidden: !this.hideDotfiles });
      index.built = Date.now();
    } catch (e) {
      index.error = e;
      throw e;
    } finally {
      index.done = true;
    }
  }

  clearSearch(cx) {
    this.input.set_value("");
    this.search("", cx);
  }

  openHit(i, cx) {
    const path = this.hits?.[i];
    if (!path) return;
    this.hit = i;
    this.input.blur();
    if (path.endsWith("/")) this.reveal(path.slice(0, -1), cx);
    else this.show(path, cx);
    cx.notify();
  }

  // Opens a folder and its parents in the list, then scrolls it to the top.
  reveal(path, cx) {
    const context = this.context, parts = path.split("/");
    this.clearSearch(cx);
    this.revealed = path;
    cx.spawn(async cx => {
      try {
        for (let depth = 1; depth <= parts.length; depth++) {
          const folder = parts.slice(0, depth).join("/");
          this.folders.add(folder);
          await this.loadFolder(folder, context);
          if (!this.current(context)) return;
        }
        const paths = this.listedPaths("");
        const index = paths.indexOf(path);
        if (index < 0) { this.error = `${path} is beyond the list's entry limit`; cx.notify(); return; }
        // Scrolling only moves as far as needed, so go past the folder first and come back up to it.
        this.scroll.scroll_to_item(paths.length - 1);
        cx.notify();
        await cx.sleep(100);
        this.scroll.scroll_to_item(index);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      cx.notify();
    });
  }

  searchKey(key, cx) {
    if (key === "escape") {
      if (this.query) this.clearSearch(cx);
      else this.input.blur();
    } else if (key === "down" || key === "up") {
      const count = this.hits?.length ?? 0;
      if (!count) return;
      this.hit = (this.hit + (key === "down" ? 1 : count - 1)) % count;
      this.hitScroll.scroll_to_item(this.hit);
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  hitRows(t) {
    return (this.hits ?? []).map((path, i) => {
      const folder = path.endsWith("/"), bare = folder ? path.slice(0, -1) : path, cut = bare.lastIndexOf("/");
      return h_flex().id(`hit-${path}`).h(28 * this.zoom).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
        .when(i === this.hit, el => el.bg(t.hover)).hover(s => s.bg(t.hover)).tooltip(path)
        .on_click((_e, cx) => this.openHit(i, cx))
        .child(svg(`mods/my-files/${folder ? "folder" : "file"}.svg`).size(14 * this.zoom).flex_none().text_color(t.muted))
        .child(div().flex_none().max_w(220 * this.zoom).truncate().child(bare.slice(cut + 1)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5 * this.zoom).text_color(t.dim).child(bare.slice(0, Math.max(0, cut))));
    });
  }

  searchStatus() {
    if (this.searchError) return this.searchError;
    if (!this.hits) return this.index && !this.index.done ? "Listing files…" : "Searching…";
    if (!this.hits.length) return "No matching files";
    return this.hits.length === MAX_HITS ? `Showing the best ${MAX_HITS} matches` : null;
  }

  async close() {
    if (this.index) await removeIndex(this.indexName, this.index);
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (this.query) this.clearSearch(cx);
      this.closed = null;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  toggleHidden(cx) {
    this.hideDotfiles = !this.hideDotfiles;
    localStorage.setItem(HIDE_DOTFILES, String(this.hideDotfiles));
    if (this.query) this.search(this.query, cx);
    cx.notify();
  }

  visible(prefix) {
    const entries = this.entries.get(prefix) ?? [];
    return this.hideDotfiles ? entries.filter(e => !e.name.startsWith(".")) : entries;
  }

  // Text size of this panel only; the app's own zoom scales everything.
  zoomBy(step, cx) {
    this.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((this.zoom + step) * 10) / 10));
    localStorage.setItem(ZOOM, String(this.zoom));
    cx.notify();
  }

  zoomButton(id, sign, label, step, t) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_size(15).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(`${label} (now ${Math.round(this.zoom * 100)}%)`)
      .on_click((_e, cx) => this.zoomBy(step, cx))
      .child(sign);
  }

  toggleWrap(cx) {
    this.wrap = !this.wrap;
    localStorage.setItem(WRAP_LINES, String(this.wrap));
    this.code?.set_soft_wrap(this.wrap);
    cx.notify();
  }

  // A path Ctrl-clicked in a terminal (see link.js).
  openRequested(cx) {
    const request = shared(OPEN_REQUEST);
    if (!request || request.at === this.requestSeen || Date.now() - request.at > REQUEST_MAX_AGE || !this.root) return;
    this.requestSeen = request.at;
    const prefix = under(this.root, "");
    const path = request.path.startsWith(prefix) ? request.path.slice(prefix.length) : request.path;
    if (!request.folder) { this.show(path, cx); return; }
    this.show(null);
    if (path === request.path) this.error = `${path} is outside the folder this list shows`;
    else this.reveal(path, cx);
  }

  // Back and forward, for the header arrow and the mouse's side buttons.
  back(cx) {
    if (!this.file) return;
    this.closed = this.file;
    this.show(null);
    cx.notify();
  }

  forward(cx) {
    if (this.file || !this.closed) return;
    this.show(this.closed, cx);
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        this.code.set_soft_wrap(this.wrap);
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // The list's rows as paths, in the order rows() draws them.
  listedPaths(prefix) {
    return this.visible(prefix).flatMap(entry => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.dir && this.folders.has(path) ? [path, ...this.listedPaths(path)] : [path];
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.visible(prefix)) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28 * this.zoom).flex_none().pl(8 + depth * 18 * this.zoom).pr(8).gap(7).items_center().rounded(7).cursor_pointer().when(path === this.revealed, el => el.bg(t.hover)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/my-files/chevron-${open ? "down" : "right"}.svg`).size(12 * this.zoom).flex_none().text_color(t.dim) : div().w(12 * this.zoom).flex_none())
        .child(svg(`mods/my-files/${entry.dir ? "folder" : "file"}.svg`).size(14 * this.zoom).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    this.openRequested(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    const hiddenLabel = this.hideDotfiles ? "Show hidden files" : "Hide hidden files";
    const wrapLabel = this.wrap ? "Stop wrapping lines" : "Wrap lines";
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .on_mouse_down("back", (_e, cx) => this.back(cx))
      .on_mouse_down("forward", (_e, cx) => this.forward(cx))
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.back(cx)).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .child(this.zoomButton("files-smaller", "−", "Smaller text", -ZOOM_STEP, t))
        .child(this.zoomButton("files-larger", "+", "Larger text", ZOOM_STEP, t))
        .when(!this.file, el => el.child(div().id("files-hidden").size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(this.hideDotfiles ? t.dim : t.foreground).hover(s => s.bg(t.hover))
          .accessibility_label(hiddenLabel).tooltip(hiddenLabel)
          .on_click((_e, cx) => this.toggleHidden(cx))
          .child(svg(`mods/my-files/eye${this.hideDotfiles ? "-off" : ""}.svg`).size(14))))
        .when(Boolean(this.file), el => el.child(div().id("files-wrap").size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(this.wrap ? t.foreground : t.dim).when(this.wrap, b => b.bg(t.hover)).hover(s => s.bg(t.hover))
          .accessibility_label(wrapLabel).tooltip(wrapLabel)
          .on_click((_e, cx) => this.toggleWrap(cx))
          .child(svg("mods/my-files/wrap.svg").size(14)))))
      .when(!this.file, el => el.child(h_flex().h(32).flex_none().mx(8).mt(4).px(8).items_center().rounded(8).border_1().border_color(t.border)
        .on_key_down((e, cx) => this.searchKey(e.key, cx))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground))))
      .when(!this.file && Boolean(this.query), el => el.child(v_flex().id("files-hits").text_size(13 * this.zoom).flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.hitScroll).p(6)
        .children(this.hitRows(t))
        .when(Boolean(this.searchStatus()), el => el.child(div().p(8).text_size(11.5).text_color(t.dim).child(this.searchStatus())))))
      .when(!this.file && !this.query, el => el.child(v_flex().id("files-tree").text_size(13 * this.zoom).flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.visible("").length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.entries.get("")?.length ? "Only hidden files" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size * this.zoom).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
