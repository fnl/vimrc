// Fuzzy search over every file and folder path under a folder: fd lists them once, fzf filters that list.
import { exec } from "herdr";

export const MAX_HITS = 100;

// Version control, caches, trash and installed packages: most of a home folder, rarely what you look for.
const SKIP = [".git", "node_modules", ".venv", "__pycache__", ".cache", "Trash", ".var", ".npm", ".rustup",
  ".cargo/registry", "go/pkg", ".local/share/flatpak"].map(name => `--exclude '${name}'`).join(" ");

const INDEX = '"${XDG_CACHE_HOME:-$HOME/.cache}/herdr-my-files/$1"';
const LIST = `umask 077; index=${INDEX}
fd=$(command -v fdfind || command -v fd) || { echo "Search needs fd" >&2; exit 127; }
mkdir -p "\${index%/*}" || exit
# Lists left behind by a reload or crash; a live one is rebuilt within a minute of its last use.
find "\${index%/*}" -name 'index-*' -mmin +60 -delete
cd "$2" && "$fd" --type f --type d --type l --no-ignore --one-file-system ${SKIP} --color never $3 > "$index"`;
const FILTER = `index=${INDEX}
# A desktop launch has no shell PATH, so also look where fzf's own installer puts it.
fzf=$(command -v fzf || command -v "$HOME/.fzf/bin/fzf") || { echo "Search needs fzf" >&2; exit 127; }
"$fzf" --filter="$2" < "$index" | head -n ${MAX_HITS}`;
const REMOVE = `rm -f ${INDEX}`;

async function sh(script, args, on) {
  const result = await exec("sh", ["-c", script, "files", ...args], { on, timeout: 120000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Search failed");
  return result.stdout;
}

export function buildIndex(name, { root, on, hidden }) {
  return sh(LIST, [name, root, hidden ? "--hidden" : ""], on);
}

// Paths relative to the indexed folder, best match first; folders end in "/".
export async function searchIndex(name, query, { on }) {
  const stdout = await sh(FILTER, [name, query], on);
  return stdout.split("\n").filter(Boolean).map(path => path.replace(/^\.\//, ""));
}

export function removeIndex(name, { on }) {
  return sh(REMOVE, [name], on);
}
