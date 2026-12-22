# Colmena por dentro

Tu equipo de agentes de programación en una ventana. Das un objetivo, el orquestador lo reparte en
tareas y cada agente (Claude Code u OpenCode) trabaja en su propia rama y git worktree. Colmena
integra las entregas en local una a una, ejecuta la comprobación y, si falla, revierte y devuelve
el trabajo al agente. Nunca hace push.

## Usar

    npm run tauri dev                  # desarrollo
    npm run tauri build                # .deb, .rpm, AppImage y binario
    colmena ~/ruta/al/repo             # abrir un repo directamente

Requisitos: el repo necesita al menos un commit; `claude` y/o `opencode` en el PATH.

## Cómo funciona

- Tablero en `.colmena/board.json` (ignorado por git vía `.git/info/exclude`).
- Cada tarea: rama `colmena/<id>` en `.colmena/worktrees/<id>`.
- Dos tareas cuyos archivos se solapan nunca corren a la vez; las dependencias esperan a estar integradas.
- Claude Code corre interactivo en un PTY; sus hooks Stop/Notification avisan a Colmena.
  OpenCode corre con `opencode run`; terminar = entregar.
- Entrega = commits en la rama. Integración: `merge --no-ff`, comprobación, `revert` si falla (máx. N intentos).
- Memoria compartida en `.colmena/memory.md`; cada agente trabaja con una copia y lo nuevo se junta al entregar.
- Salida de cada agente en `.colmena/run/<id>.log`.

## Orquestador siempre abierto (0.8.0)

Panel a la derecha (botón «Orquestador»): una sesión de Claude Code en la copia principal del proyecto, que
se recupera cada vez que abres Colmena (`board.chat_session`, `--resume`). Hace él mismo los cambios pequeños
y les hace commit. Lo grande lo manda al equipo escribiendo JSON en `.colmena/inbox/`:

    {"objetivo": "..."}                                  → al planificador
    {"tarea": {"titulo": "...", "instrucciones": "...", "archivos": ["..."], "agente": "opencode"}}

Mientras responde un mensaje (hooks UserPromptSubmit → Stop en `.colmena/run/orquestador.events`) Colmena
no integra entregas, para no mezclar su trabajo a medias.

## Novedades para el orquestador (0.10.0)

Colmena apunta lo que pasa en el equipo en `.colmena/run/orquestador.novedades`; el hook UserPromptSubmit
del chat lo añade a tu siguiente mensaje y lo vacía. Lo importante (objetivo terminado, tarea fallida, error del
planificador o de la instalación) además hace que Colmena le escriba «Colmena: hay novedades importantes…»
cuando está libre, ya respondió algo desde que arrancó y llevas 30 s sin escribir. Desactivable en Ajustes.

## Assets con IA local (0.11.0)

`herramientas/colmena-asset` (Colmena lo instala en ~/.local/bin al arrancar): `imagen` (NoctQ/Qwen-Image 2.1 en
ComfyUI, PNG con transparencia), `3d` (concepto con NoctQ → Pixal3D → remesh, decimate a N caras, PBR → GLB, más una
vista previa de 4 lados) y `estilo` (texto común en `.colmena/assets/estilo.txt` que se añade a todo). Cada resultado
se apunta en `.colmena/assets/indice.jsonl` del proyecto principal (también desde worktrees) y se ve en «Assets».
NoctQ y Pixal3D no caben juntos en 30 GB de RAM: la herramienta libera ComfyUI al cambiar de uno a otro.

## Capturas del juego (0.12.0)

`herramientas/colmena-captura`: ejecuta el proyecto Godot en gamescope headless (GPU real, sin ventana) con
`--write-movie`, con XDG_DATA_HOME aparte (no toca partidas), y deja N capturas en la galería con los errores del
juego. Se ejecuta tras cada integración, desde «Galería → Capturas» y en la revisión final (Claude mira los PNG).

## Pizarra (0.13.0)

Pestaña «Pizarra» en la cabecera (junto a «Agentes»; desde 0.13.1 ya no es ventana aparte; los terminales siguen vivos detrás y el chat del orquestador queda a la derecha), inspirada en Milanote: notas con Markdown
ligero, listas de tareas, títulos, enlaces, columnas (se arrastran tarjetas dentro), tableros dentro de tableros
(con migas de pan), bocetos a mano, muestras de color, imágenes pegadas o arrastradas, y assets/modelos 3D/capturas
desde el panel de la galería (los modelos se giran con three.js). Líneas entre tarjetas desde el punto del borde, con
texto, color, flecha y sentido. Colores de tarjeta, selección múltiple, copiar/pegar, duplicar (Ctrl+D), deshacer,
búsqueda en todos los tableros (Ctrl+F), zoom con Ctrl+rueda. Se guarda sola en `.colmena/pizarra.json`; las
imágenes pegadas van a `.colmena/pizarra/`.

## 0.14.0: la pizarra trabaja con el equipo

- **Avisos del escritorio** (`notify-send`, agrupados) cuando termina un objetivo, algo falla o te necesita, solo si
  Colmena no está delante. Ajustes → «Avisos en el escritorio».
- **`colmena-pizarra`** (`leer`, `montar archivo.json`, `ejemplo`): Claude y el orquestador montan tableros (títulos,
  resumen, columnas, notas, tareas, imágenes, capturas, assets, modelos 3D, líneas con texto). Colmena recoge
  `.colmena/pizarra-entrada/*.json` y lo aplica (idempotente) a `.colmena/pizarra.json` y a la pestaña abierta.
- La **revisión final** deja un tablero «Resumen: …» con lo hecho, capturas, cómo está hecho, problemas y el
  **siguiente hito propuesto**.
- **Repartir desde la pizarra**: selección → «Repartir…» → objetivo para el planificador, o al chat del orquestador.
- **Generar desde una nota**: imagen o 3D solo para la galería (`colmena-asset` sin `-o`, con `--etiqueta`); aparece al
  lado de la nota, unida.
- **Lotes** en la Galería («Varios a la vez», una línea por asset, uno detrás de otro).
- **Comparar capturas** antes/después con una barra deslizante.
- **Modelos 3D más limpios**: concepto sin suelo ni escombros, piezas sueltas < 6 % fuera, y `--huella N`: apoyado en
  y=0, centrado y con N unidades de lado (nodo raíz en el GLB, sin tocar la malla).
- **Probar balance**: tarea de Claude que escribe un bot en `tests/bot/`, juega horas simuladas sin ventana y deja
  el informe y propuestas (con valores) en la pizarra, sin tocar el juego.

## Idiomas (0.17.0)

La clave es siempre el texto en español. En la interfaz, `tr("texto")` busca en `src/idioma/en.ts`; en Rust, `txt!("es", "en", …)`,
`bail_txt!`, `anyhow_txt!` e `idioma::tr("es", "en")` llevan los dos juntos. El idioma se guarda en `idioma`, en la carpeta de
configuración; la primera vez se toma del sistema. Las instrucciones a los agentes siguen en español, con un aviso de responder en
inglés (`idioma::prompt_hint`). No uses `tr()` en identificadores internos (`"tareas"`, `"agentes"`).
Las herramientas de Python llevan `T("es", "en")` y su ayuda en `AYUDA_EN`; el idioma sale de `COLMENA_IDIOMA` o del mismo archivo.

## Primer arranque (0.18.0)

Sin proyecto abierto se ve `src/Bienvenida.tsx`: qué agentes hay instalados, la orden para instalar los que faltan (`AgentInfo.install`)
y lo imprescindible (`system_check`: git y python3). No deja abrir un proyecto sin al menos un agente. No comprueba si has iniciado sesión.

## Web

`web/plantilla.html` (los dos idiomas juntos, `[[English||Español]]`) y `web/estilo.css`; `python3 web/generar.py` la monta en `_web/`.
La demostración es la interfaz real con `docs/demo/demo.js` en lugar de Rust. `web.yml` la publica en GitHub Pages al cambiar algo en main
y al publicar una versión, con los enlaces de la última versión publicada. La tarjeta de Discord lleva ahí (`WEB` en `discord.rs`).
`web/web.js` mueve el panal de la portada, el recorrido y la noche; el panal y la demostración (`demo.js` con `?vivo=N`, un equipo simulado
sobre la interfaz real) usan los mismos objetivos de `docs/demo/objetivos.js`. Con movimiento reducido o sin JavaScript se ve todo terminado.
