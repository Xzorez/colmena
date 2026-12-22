#!/usr/bin/env python3
"""Monta la web en _web/: python3 web/generar.py [versión]

plantilla.html lleva los dos idiomas como [[English||Español]]; sale index.html y es/index.html.
La demostración es la interfaz de verdad (npx vite build --base=./) con docs/demo/demo.js en lugar de Rust.
"""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
SALIDA = RAIZ / "_web"
WEB = "https://xzorez.github.io/colmena/"
REPO = "https://github.com/Xzorez/colmena"

version = (sys.argv[1] if len(sys.argv) > 1 else json.loads((RAIZ / "package.json").read_text())["version"]).lstrip("v")
shutil.rmtree(SALIDA, ignore_errors=True)
subprocess.run(["npx", "vite", "build", "--base=./", f"--outDir={SALIDA / 'demo'}", "--emptyOutDir"], cwd=RAIZ, check=True)
demo = SALIDA / "demo/index.html"
demo.write_text(demo.read_text().replace("<head>", '<head><script src="./objetivos.js"></script><script src="./demo.js"></script>', 1))
for archivo in ("objetivos.js", "demo.js"):
    shutil.copy(RAIZ / "docs/demo" / archivo, SALIDA / "demo")
shutil.copytree(RAIZ / "docs/imagenes", SALIDA / "imagenes")
shutil.copytree(RAIZ / "web/fuentes", SALIDA / "fuentes")
shutil.copy(RAIZ / "web/estilo.css", SALIDA)
shutil.copy(RAIZ / "web/web.js", SALIDA)
shutil.copy(RAIZ / "public/colmena.svg", SALIDA)

plantilla = (RAIZ / "web/plantilla.html").read_text()
for n, (destino, raiz) in enumerate((("index.html", ""), ("es/index.html", "../"))):
    html = re.sub(r"\[\[(.*?)\|\|(.*?)\]\]", lambda m: m[n + 1], plantilla, flags=re.S)
    for clave, valor in {"R": raiz, "V": version, "WEB": WEB, "REPO": REPO, "BAJAR": f"{REPO}/releases/download/v{version}"}.items():
        html = html.replace("{{" + clave + "}}", valor)
    assert "[[" not in html and "{{" not in html, "queda algo sin sustituir"
    (SALIDA / destino).parent.mkdir(exist_ok=True)
    (SALIDA / destino).write_text(html)
print(f"Web lista en {SALIDA} (versión {version})")
