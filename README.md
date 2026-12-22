# Colmena

**English** · [Español](README.es.md)

A team of coding agents in one window. You give Colmena a goal; it splits the goal into tasks and hands them to several agents (Claude Code, Codex, OpenCode, Kilo or a local model through Ollama) that work at the same time, each in its own git branch and worktree. Colmena merges the results locally one by one, runs your test command after each merge, and sends the work back to the agent if it fails.

**[Website and downloads](https://xzorez.github.io/colmena/)**

> **Status: early.** Linux only. The interface is in English and Spanish.

![The team at work: task board, two agents and the orchestrator chat](docs/imagenes/equipo-en.png)

## Read this before using it

Colmena starts coding agents that **run commands on your computer without asking you first**. A git worktree keeps their changes apart, but it is **not a sandbox**: an agent can read and change anything your user can.

- Codex runs with `--dangerously-bypass-approvals-and-sandbox`, OpenCode and Kilo with `--auto`, and Claude Code in permission mode `auto`.
- When all tasks are done, Colmena runs the project's `instalar.sh` by default. You can turn this off in Settings.
- Only open projects you trust, commit your work first, and prefer a separate user or virtual machine for anything delicate.
- Agents use your own accounts, so their usage limits and costs are yours.

Colmena itself never pushes.

## What it does

- Plans a goal into tasks with dependencies, and never runs two tasks that touch the same files at once.
- Picks an agent by difficulty, and hands tasks over when one runs out of quota.
- A chat with an orchestrator that knows how the team is doing.
- Memory shared by all agents, a night shift with budget and end time, and a final review.
- A whiteboard for ideas, which agents can read and fill in.
- Optional: screenshots of Godot games (needs `gamescope`) and local images and 3D models (needs ComfyUI and specific models; experimental).

![The whiteboard](docs/imagenes/pizarra-en.png)

## Requirements

- Linux with WebKitGTK 4.1, `git` and `python3`
- Claude Code, for planning and the orchestrator chat. The other agents are optional

## Build from source

You need Node 22 or later, Rust, and [Tauri's Linux dependencies](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri dev     # development
npm run tauri build   # .deb, .rpm and AppImage in src-tauri/target/release/bundle
```

Open a project from the window, or with `colmena ~/path/to/repo`. How it works inside: [docs/DESARROLLO.md](docs/DESARROLLO.md) (Spanish).

## License

[GPL-3.0](LICENSE). Colmena is a personal project, not affiliated with the makers of the agents it runs.
