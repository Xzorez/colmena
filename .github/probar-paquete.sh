#!/bin/bash
# Instala un paquete en un sistema limpio y comprueba que Colmena abre su ventana. Uso: probar-paquete.sh deb|rpm|appimage
set -eux
tipo=$1
export DEBIAN_FRONTEND=noninteractive
case $tipo in
  deb) apt-get update -q; apt-get install -yq ./paquetes/deb/*.deb; apt-get install -yq xvfb xauth x11-utils imagemagick procps; prog=(colmena) ;;
  rpm) dnf install -yq ./paquetes/rpm/*.rpm; dnf install -yq xorg-x11-server-Xvfb xwininfo ImageMagick procps-ng; prog=(colmena) ;;
  appimage) apt-get update -q; apt-get install -yq xvfb xauth x11-utils imagemagick procps libgl1 libegl1 libgles2 libgtk-3-0t64 libfontconfig1; chmod +x paquetes/appimage/*.AppImage
            prog=(paquetes/appimage/*.AppImage --appimage-extract-and-run) ;;
esac
# Lo que Colmena necesita por sí misma tiene que venir con el paquete.
[ "$tipo" = appimage ] || { command -v git; command -v python3; }
Xvfb :9 -screen 0 1280x800x24 & sleep 2
export DISPLAY=:9 LANG=C.UTF-8 WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1
"${prog[@]}" > colmena.log 2>&1 & pid=$!
sleep 25
cat colmena.log
kill -0 $pid
xwininfo -root -tree | grep '"Colmena"'
import -window root captura.png
# Una ventana en blanco tiene un puñado de colores; la bienvenida, muchos más.
colores=$(identify -format %k captura.png); echo "colores: $colores"; [ "$colores" -gt 60 ]
