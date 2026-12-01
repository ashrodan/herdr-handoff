#!/bin/sh
# Install the Handoff mods into Herdr and point them at this repo's CLI.
#
#   scripts/install.sh                     copy the mods and check them
#   scripts/install.sh --key cmd-shift-y   also bind a key to the dialog
#   scripts/install.sh --layout NAME       also add, to layouts/NAME.json:
#       - a "Hand off" button beside the block named by --beside (default ship-it,
#         else the tabs bar)
#       - "Hand off…" on terminal right-click (root "terminal_menu": "handoff-menu")
#     The layout is backed up once to NAME.json.before-handoff (never overwritten).
#     Herdr's own layouts (main, terminals, win98) are refused: clone one first.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
app=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
key= layout= beside=ship-it
while [ $# -gt 0 ]; do
  case "$1" in
    --key) key=$2; shift 2 ;;
    --layout) layout=$2; shift 2 ;;
    --beside) beside=$2; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done

for m in handoff handoff-button handoff-menu; do
  mkdir -p "$app/mods/$m"
  cp "$repo/mods/$m/main.js" "$repo/mods/$m/mod.json" "$app/mods/$m/"
done
printf '// Written by %s/scripts/install.sh: edit mods/handoff/where.js there.\nexport const CLI = "%s/bin/herdr-handoff";\n' "$repo" "$repo" > "$app/mods/handoff/where.js"

if [ -n "$key" ]; then
  node - "$app/keys.json" "$key" <<'EOF'
const fs = require("fs"); const [file, key] = process.argv.slice(2);
const k = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
k.global = k.global || {};
if (k.global[key] && k.global[key] !== "mod.open:handoff") { console.error(`${key} is bound to ${k.global[key]}: pick another key`); process.exit(1); }
k.global[key] = "mod.open:handoff";
fs.writeFileSync(file, JSON.stringify(k, null, 2) + "\n");
console.log(`bound ${key} to mod.open:handoff`);
EOF
fi

if [ -n "$layout" ]; then
  case "$layout" in main|terminals|win98) echo "$layout is Herdr's own layout and is replaced on every start: clone it first (layout.clone)" >&2; exit 1 ;; esac
  file="$app/layouts/$layout.json"
  [ -f "$file" ] || { echo "no layout $file" >&2; exit 1; }
  [ -f "$file.before-handoff" ] || cp "$file" "$file.before-handoff"
  node - "$file" "$beside" <<'EOF'
const fs = require("fs"); const [file, beside] = process.argv.slice(2);
const root = JSON.parse(fs.readFileSync(file, "utf8"));
root.terminal_menu = "handoff-menu";
const has = (n) => n && (n.id === "handoff-button" || (n.children || []).some(has));
const find = (n, id, parent) => {
  if (!n || typeof n !== "object") return null;
  if (n.id === id) return { node: n, parent };
  for (const c of n.children || []) { const r = find(c, id, n); if (r) return r; }
  return null;
};
if (!has(root)) {
  const at = find(root, beside) || find(root, "tabs");
  if (!at || !at.parent) { console.error(`no block "${beside}" or "tabs" to put the button beside; add it by hand`); process.exit(1); }
  const { node, parent } = at;
  const i = parent.children.indexOf(node);
  // The block becomes a row: the block itself, then the button.
  parent.children[i] = {
    id: `${node.id}-row`, type: "row", ...(node.size ? { size: node.size } : {}),
    ...(node.window_drag ? { window_drag: true } : {}),
    children: [{ ...node, size: { weight: 1 } }, { id: "handoff-button", type: "block", size: { px: 104 }, content: { mod: "handoff-button" } }],
  };
  console.log(`added the Hand off button beside ${node.id}`);
}
fs.writeFileSync(file, JSON.stringify(root, null, 2) + "\n");
console.log(`terminal right-click menu: handoff-menu (backup: ${file}.before-handoff)`);
EOF
fi

for m in handoff handoff-button handoff-menu; do herdr-app check "$app/mods/$m"; done
echo "installed into $app/mods (CLI $repo/bin/herdr-handoff)"
