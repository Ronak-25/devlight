# Written by DevLite, and written again when it changes. A zsh that DevLite starts reads this file
# in place of ~/.zshenv: it puts everything back, reads yours, and then tells DevLite what is typed
# at the prompt, so that it can suggest commands. Settings > Terminal turns that off.
if (( ${+DEVLITE_ZDOTDIR} )); then
  export ZDOTDIR="$DEVLITE_ZDOTDIR"
  'builtin' 'unset' 'DEVLITE_ZDOTDIR'
else
  'builtin' 'unset' 'ZDOTDIR'
fi
{
  if [[ -r "${ZDOTDIR-$HOME}/.zshenv" ]]; then
    'builtin' 'source' '--' "${ZDOTDIR-$HOME}/.zshenv"
  fi
} always {
  if [[ -o interactive && -n "$DEVLITE_SUGGEST" ]]; then
    'builtin' 'typeset' '-g' _devlite_id="$DEVLITE_SUGGEST"
    # At the first prompt, when your own files have been read.
    _devlite_start() {
      emulate -L zsh
      precmd_functions=(${precmd_functions:#_devlite_start})
      # Another tool that does the same is left to it.
      (( ${+functions[_zsh_autosuggest_start]} )) && return
      autoload -Uz add-zle-hook-widget 2>/dev/null || return
      add-zle-hook-widget line-pre-redraw _devlite_typed 2>/dev/null || return
      add-zle-hook-widget line-finish _devlite_done
    }
    _devlite_say() { 'builtin' 'print' -rn -- $'\e]6973;'"$_devlite_id;$1;$2"$'\a' > "$TTY" }
    _devlite_typed() {
      emulate -L zsh
      [[ $CONTEXT == start ]] || return 0
      local text=$BUFFER
      # Only what is typed at its end: not a command from the history, nor one of several lines.
      if (( CURSOR != $#BUFFER || HISTNO != HISTCMD || $#BUFFER > 300 )) || [[ $BUFFER == *[[:cntrl:]]* ]]; then
        text=
      fi
      [[ $text == "$_devlite_last" ]] && return 0
      'builtin' 'typeset' '-g' _devlite_last=$text
      _devlite_say e "$text"
    }
    _devlite_done() {
      emulate -L zsh
      'builtin' 'typeset' '-g' _devlite_last=
      local text=$BUFFER
      if (( $#BUFFER > 300 )) || [[ $CONTEXT != start || $BUFFER == *[[:cntrl:]]* ]]; then text=; fi
      _devlite_say d "$text"
    }
    zle -N _devlite_typed
    zle -N _devlite_done
    'builtin' 'typeset' '-ga' precmd_functions
    precmd_functions+=(_devlite_start)
  fi
  'builtin' 'unset' 'DEVLITE_SUGGEST'
}
