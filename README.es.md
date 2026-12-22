# Colmena

[English](README.md) · **Español**

Un equipo de agentes de programación en una ventana. Le das un objetivo a Colmena, lo divide en tareas y las reparte entre varios agentes (Claude Code, Codex, OpenCode, Kilo o un modelo local con Ollama) que trabajan a la vez, cada uno en su rama y su worktree de git. Colmena integra los resultados en local uno a uno, pasa tus pruebas después de cada integración y, si fallan, devuelve el trabajo al agente.

**[Web y descargas](https://xzorez.github.io/colmena/es/)**

> **Estado: en sus inicios.** Solo Linux. Interfaz en español e inglés.

![El equipo trabajando: tablero de tareas, dos agentes y el chat del orquestador](docs/imagenes/equipo-es.png)

## Léelo antes de usarla

Colmena abre agentes que **ejecutan órdenes en tu ordenador sin preguntarte antes**. Un worktree de git separa sus cambios, pero **no es un entorno aislado**: un agente puede leer y cambiar todo lo que puede tu usuario.

- Codex se ejecuta con `--dangerously-bypass-approvals-and-sandbox`, OpenCode y Kilo con `--auto`, y Claude Code en modo de permisos `auto`.
- Al terminar todas las tareas, Colmena ejecuta el `instalar.sh` del proyecto por defecto. Se puede desactivar en Ajustes.
- Abre solo proyectos de confianza, haz commit antes y, para algo delicado, usa otro usuario o una máquina virtual.
- Los agentes usan tus cuentas: sus límites y costes son tuyos.

Colmena nunca hace push por sí misma.

## Qué hace

- Convierte un objetivo en tareas con dependencias, y nunca ejecuta a la vez dos que toquen los mismos archivos.
- Elige el agente según la dificultad y pasa sus tareas a otro si se queda sin cuota.
- Chat con un orquestador que sabe cómo va el equipo.
- Memoria común, turno de noche con presupuesto y hora de fin, y revisión final.
- Pizarra para ideas, que los agentes pueden leer y rellenar.
- Opcional: capturas de juegos de Godot (necesita `gamescope`) e imágenes y modelos 3D locales (necesita ComfyUI y modelos concretos; experimental).

![La pizarra](docs/imagenes/pizarra-es.png)

## Requisitos

- Linux con WebKitGTK 4.1, `git` y `python3`
- Claude Code, para planificar y para el chat del orquestador. Los demás agentes son opcionales

## Compilar

Hacen falta Node 22 o posterior, Rust y [las dependencias de Tauri para Linux](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri dev     # desarrollo
npm run tauri build   # .deb, .rpm y AppImage en src-tauri/target/release/bundle
```

Abre un proyecto desde la ventana o con `colmena ~/ruta/al/repo`. Cómo funciona por dentro: [docs/DESARROLLO.md](docs/DESARROLLO.md).

## Licencia

[GPL-3.0](LICENSE). Colmena es un proyecto personal, sin relación con los creadores de los agentes que usa.
