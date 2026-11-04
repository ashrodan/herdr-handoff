#!/bin/sh
# Install the Handoff mod into Herdr and point it at this repo's CLI.
#   scripts/install.sh            copy mods/handoff and check it
#   scripts/install.sh --key K    also bind key K (e.g. cmd-shift-y) to mod.open:handoff
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
app=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
dest="$app/mods/handoff"
key=
while [ $# -gt 0 ]; do
  case "$1" in
    --key) key=$2; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
mkdir -p "$dest"
cp "$repo/mods/handoff/main.js" "$repo/mods/handoff/mod.json" "$dest/"
printf '// Written by %s/scripts/install.sh: edit mods/handoff/where.js there.\nexport const CLI = "%s/bin/herdr-handoff";\n' "$repo" "$repo" > "$dest/where.js"
if [ -n "$key" ]; then
  node -e '
    const fs = require("fs"); const [file, key] = process.argv.slice(1);
    const k = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    k.global = k.global || {};
    if (k.global[key] && k.global[key] !== "mod.open:handoff") { console.error(`${key} is bound to ${k.global[key]}: pick another key`); process.exit(1); }
    k.global[key] = "mod.open:handoff";
    fs.writeFileSync(file, JSON.stringify(k, null, 2) + "\n");
  ' "$app/keys.json" "$key"
  echo "bound $key to mod.open:handoff"
fi
herdr-app check "$dest"
echo "installed: $dest (CLI $repo/bin/herdr-handoff)"
