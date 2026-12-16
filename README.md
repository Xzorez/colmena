# Colmena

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
