# Managed in ~/.vim/zshrc
typeset -U path PATH fpath

# environment first, so plugins find pyenv and node
[ -f ~/.bash_environment ] && . ~/.bash_environment

# oh-my-zsh setup
export ZSH="$HOME/.oh-my-zsh"
ZSH_THEME=""                 # prompt is starship, see below
CASE_SENSITIVE="true"
# Uncomment the following line if you want to change the command execution time
# stamp shown in the history command output.
# set a custom format using the strftime function format specifications
# see 'man strftime' for details
HIST_STAMPS="yyyy-mm-dd"
zstyle ':omz:update' mode auto
zstyle ':omz:plugins:nvm' lazy yes   # load nvm on first use of nvm/node/npm
plugins=(git nvm pyenv vim-interaction zsh-sdkman)
[ -r "$ZSH/oh-my-zsh.sh" ] && source "$ZSH/oh-my-zsh.sh"

alias ls='ls --color'
alias l='ls'
alias ll='ls -lh'
alias la='l -A'
alias ..='cd ..'
alias ...='cd ../..'

alias mvim="mvim --servername gvim" # vim-interaction support
# fzf content in all files in CWD and beyond, and open selected file in vim
alias fzv='vim $(rg . | fzf | cut -d ":" -f 1)'

# curl with params (use -d "JSON" for the payload)
alias curl-json='curl -H "Content-Type: application/json;charset=utf-8"'
alias curl-post='curl -X POST'
alias curl-post-json='curl -X POST -H "Content-Type: application/json;charset=utf-8"'

# butterfish shell
alias bf='butterfish shell -p'

# a simple terminal calculator
calc() { awk "BEGIN{ print $* }"; }

# extract the longest line from a file
longestline() { awk '{ print length, $0}' "$1" | sort -nr | head -1; }

# show line number X in file Y
showline() { awk 'NR == '$1' { print; exit }' "$2"; }

# show the column number of each column in a TSV file with a title row
numtsvcols() { head -1 "$@" | tr '\t' '\n' | nl; }

# show the column number of each column in a CSV file with a title row
numcsvcols() { head -1 "$@" | tr ',' '\n' | nl; }

# count and rank the unqiue lines in a file
uniqcount() { sort "$@" | uniq -c | sort -rn | sed 's/^ *//' | sed 's/ /	/'; }


# count and rank the unique fields from a cut
cutcount() { cut "$@" | sort | uniq -c | sort -rn | sed 's/^ *//' | sed 's/ /	/'; }

# convert between DOS line-breaks and UNIX newlines
dos2unix() { awk '{ sub(/\r$/, ""); print }' "$@"; }
unix2dos() { awk '{ sub(/$/, "\r"); print }' "$@"; }

# remove Unicode BOMs from files
removeBOM() { awk '{ if (NR==1) sub(/^\xef\xbb\xbf/, ""); print }' "$@"; }

# show the ten most used commands
topten() { history | awk '{ a[$2]++ }END{ for (i in a) {print a[i] " " i} }' | sort -rn | head; }

# sort the ps output by process RSS memmory usage
psmem() { ps aux | sort -nk +6; }

# determine the external IP
myip() { dig +short myip.opendns.com @resolver1.opendns.com; }

# get a list of all TODO/FIXME tasks in the current project dir
tasks() { grep --exclude-dir=.git -rEI "TODO|FIXME" . 2>/dev/null; }

# diff two unsorted files, sorting them in memory
diff-sorted() { one="$1"; two="$2"; shift 2; diff $* <(sort "$one") <(sort "$two"); }

# remove the tags in XML documents
untag() { sed -e 's/<[^>]*>//g' "$@"; }

# show the last modified files
lt() { ls -ltrha "$@" | tail; }

# show the largest files
lS() { ls -lSrha "$@" | tail; }

# grep the ps shortcut
psgrep() { ps aux | tee >(head -1>&2) | grep -v " grep $@" | grep "$@" -i --color=auto; }

# strip outputs from Jupyter notebooks: nbstrip my_notebook.ipynb > cleaned.ipynb
alias nbstrip="jq --indent 1 \
    '(.cells[] | select(has(\"outputs\")) | .outputs) = []  \
    | (.cells[] | select(has(\"execution_count\")) | .execution_count) = null  \
    | .metadata = {\"language_info\": {\"name\": \"python\", \"pygments_lexer\": \"ipython3\"}} \
    | .cells[].metadata = {} \
    '"

# Use fuzzy finder or show and error
[ -f ~/.fzf.zsh ] && source ~/.fzf.zsh

command -v starship >/dev/null && eval "$(starship init zsh)"
command -v zoxide >/dev/null && eval "$(zoxide init zsh)"
command -v direnv >/dev/null && eval "$(direnv hook zsh)"
