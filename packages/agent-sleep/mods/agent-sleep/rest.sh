# What a sleeping tab runs in place of its agent: waits for Enter, then becomes the resumed agent.
# Usage: sh rest.sh wait|now <name> <folder> <resume command...>
# sleep.mjs types this line. It keeps the conversation in the terminal's label, so nothing is lost
# when this ends early (Ctrl+C, a restart of the computer, a resume that fails).
mode=$1 name=$2 folder=$3
shift 3
if [ "$mode" = wait ]; then
  # A stopped program can leave the terminal in its own modes, and Enter would not be read.
  stty sane
  printf '\033[?1049l\033[<99u\033[>4;0m\033[?2004l\033[?1000l\033[?1002l\033[?1003l\033[?1004l\033[?1006l\033[?25h\033[2J\033[H'
  printf '\033]0;%s\007' "$name"
  printf '\n  Sleeping: %s\n  Resumes when you come back to this tab, or press Enter.\n' "$name"
  # No terminal left to read from: end without starting anything.
  read -r _ || exit 0
fi
printf '  Resuming...\n'
cd -- "$folder" && exec "$@"
