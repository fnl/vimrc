#!/usr/bin/env bash
# Bootstrap the shell and vim environment from this repository (checked out at ~/.vim).
# Safe to re-run: tools that are present are skipped, links are refreshed, and any
# real file that is in the way is moved to <file>.bak first.
# Run it, do not source it:  bash ~/.vim/setup.sh
set -euo pipefail

dir=~/.vim
WORKSPACE=work
BIN=~/.local/bin

echo "dir=$dir"
mkdir -p "$BIN" ~/.config
export PATH="$BIN:$PATH"

# link <source> <target>: (re)create a symlink, keeping a backup of a real file
link() {
  local src=$1 dst=$2
  if [ -e "$dst" ] && [ ! -L "$dst" ]; then
    mv "$dst" "$dst.bak"
    echo "backed up $dst -> $dst.bak"
  fi
  ln -sfn "$src" "$dst"
}

# get and install distribution
git -C "$dir" submodule sync --recursive   # pick up URL changes in .gitmodules (git:// is dead on GitHub)
git -C "$dir" submodule update --init --recursive

# vim backup and tmp files
mkdir -p "$dir/backup" "$dir/tmp"

# oh-my-zsh (unattended: keep our zshrc, do not switch shells or start zsh)
if [ ! -d ~/.oh-my-zsh ]; then
  RUNZSH=no CHSH=no KEEP_ZSHRC=yes sh -c \
    "$(curl -fsSL https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh)" "" --unattended
fi

# prompt and shell tools used by bashrc and zshrc (each is optional, both rc files guard them)
command -v starship >/dev/null || curl -sS https://starship.rs/install.sh | sh -s -- --yes --bin-dir "$BIN"
command -v zoxide >/dev/null || curl -sSfL https://raw.githubusercontent.com/ajeetdsouza/zoxide/main/install.sh | sh
command -v direnv >/dev/null || curl -sfL https://direnv.net/install.sh | bin_path="$BIN" bash

# configuration files
echo "linking configuration files from $dir/* to ~/.\\1"
link "$dir/Rprofile" ~/.Rprofile
link "$dir/zshrc" ~/.zshrc
link "$dir/starship.toml" ~/.config/starship.toml
link "$dir/bashrc" ~/.bashrc          # interactive non-login shells (terminal emulators)
link "$dir/bashrc" ~/.bash_profile    # login shells
link "$dir/bash_completion" ~/.bash_completion
link "$dir/bash_completion.d" ~/.bash_completion.d
link "$dir/condarc" ~/.condarc
link "$dir/distributionrc" ~/.distributionrc
link "$dir/gitconfig" ~/.gitconfig
link "$dir/gvimrc" ~/.gvimrc
link "$dir/inputrc" ~/.inputrc
link "$dir/jshintrc" ~/.jshintrc
link "$dir/screenrc" ~/.screenrc
link "$dir/vimrc" ~/.vimrc
link "$dir/ideavimrc" ~/.ideavimrc
link "$dir/tmux.conf" ~/.tmux.conf
cp "$dir/signature" ~/.plan

# scripts and binaries
echo "linking scripts and binaries from $dir to ~/$WORKSPACE/bin"
mkdir -p ~/$WORKSPACE/bin
for f in "$dir"/bin/*; do link "$f" ~/$WORKSPACE/bin/"$(basename "$f")"; done
link "$dir/distribution/distribution" ~/$WORKSPACE/bin/distribution
link "$dir/distribution/distribution" ~/$WORKSPACE/bin/barchart

# Herdr app (Linux and macOS): link only our own mods and layouts; the app owns the rest of its home.
# Needs jq (and fzf for the picker); the git panel of my-layout-git needs the third-party mod
# github.com/rabeeh-ta/herdr-git-graph in mods/git-graph, which is not part of this repository.
echo "linking Herdr mods and layouts from $dir/herdr"
herdr_home=~/.config/herdr-app
mkdir -p "$herdr_home/mods" "$herdr_home/layouts"
for m in "$dir"/herdr/mods/*; do link "$m" "$herdr_home/mods/$(basename "$m")"; done
for f in "$dir"/herdr/layouts/*.json; do link "$f" "$herdr_home/layouts/$(basename "$f")"; done
link "$dir/herdr/AGENTS.local.md" "$herdr_home/AGENTS.local.md"
link "$dir/bin/herdr-join" "$BIN/herdr-join"

# powerline fonts (glyphs for the prompt); Nerd Fonts are an optional alternative:
# https://www.nerdfonts.com/font-downloads
# (grep -c, not -q: under pipefail grep -q ends fc-list early with SIGPIPE and the test misfires)
if [ "$(fc-list 2>/dev/null | grep -ciE 'powerline|nerd')" -eq 0 ]; then
  tmp=$(mktemp -d)
  git clone https://github.com/powerline/fonts.git --depth=1 "$tmp/fonts"
  "$tmp/fonts/install.sh"
  rm -rf "$tmp"
fi

# zsh-sdkman plugin
plugin=~/.oh-my-zsh/custom/plugins/zsh-sdkman
[ -d "$plugin" ] || git clone https://github.com/matthieusb/zsh-sdkman.git "$plugin"

# individual environment (PATH, NVM_DIR, PYENV_ROOT, ... are read from here by bashrc and zshrc)
echo "touching local bash configuration files"
touch ~/.bash_environment ~/.bash_aliases

echo "done - start a new shell: exec \$SHELL"
