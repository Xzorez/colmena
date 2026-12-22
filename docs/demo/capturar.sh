#!/bin/bash
# Capturas del README con un proyecto inventado: npm run build && docs/demo/capturar.sh
set -e
cd "$(dirname "$0")/../.."
t=$(mktemp -d); trap 'kill $srv 2>/dev/null; rm -rf "$t"' EXIT
cp -r dist "$t/web"; cp docs/demo/demo.js "$t/web/"
sed -i 's|<head>|<head><script src="/demo.js"></script>|' "$t/web/index.html"
python3 -m http.server 8933 --bind 127.0.0.1 -d "$t/web" >/dev/null 2>&1 & srv=$!
sleep 1; pids=()
foto() { chromium --headless=new --disable-gpu --user-data-dir="$t/$1" --window-size="$3" --virtual-time-budget=5000 --screenshot="docs/imagenes/$1.png" "http://127.0.0.1:8933/?$2" >/dev/null 2>&1 & pids+=($!); }
for l in en es; do
  foto "equipo-$l" "l=$l&v=agentes" 1920,960
  foto "pizarra-$l" "l=$l&v=pizarra" 1500,720
  foto "inicio-$l" "l=$l&w=1" 1100,900
done
wait "${pids[@]}"
