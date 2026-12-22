// A made-up project in place of the Rust side, to take the README screenshots (see capturar.sh).
(() => {
  const q = new URLSearchParams(location.search);
  const es = q.get("l") === "es";
  const L = (a, b) => (es ? a : b);
  const now = Math.floor(Date.now() / 1000);
  const task = (id, title, prompt, status, agent, difficulty, files, deps, cost) => ({
    id, title, prompt, status, agent, difficulty, files, deps, attempts: 0, base: "a", note: "", created_at: now, delivered_at: now,
    usage: { input: cost * 9e4, output: cost * 2e4, cache_read: cost * 7e5, cache_write: 0, cost, models: {} },
    active_ms: cost * 2.4e5, review_reason: "", night: false, handoff: false, final_review: id === "t7",
  });
  const tasks = [
    task("t1", L("Modelo de datos y API", "Data model and API"), L("Recetas, ingredientes y búsqueda", "Recipes, ingredients and search"), "landed", "claude", "hard", ["src/api/"], [], 1.42),
    task("t2", L("Importar desde una web", "Import from a website"), L("Leer la receta de una URL", "Read a recipe from a URL"), "landed", "codex", "medium", ["src/import/"], ["t1"], 0),
    task("t3", L("Lista de la compra", "Shopping list"), L("Sumar ingredientes de varias recetas", "Add up ingredients from several recipes"), "running", "claude", "medium", ["src/shopping/"], ["t1"], 0.63),
    task("t4", L("Buscador con filtros", "Search with filters"), L("Por tiempo, dieta e ingredientes", "By time, diet and ingredients"), "running", "codex", "medium", ["src/search/"], ["t1"], 0),
    task("t5", L("Traducciones", "Translations"), L("Textos en cuatro idiomas", "Texts in four languages"), "pending", "opencode", "easy", ["locales/"], ["t3", "t4"], 0),
    task("t7", L("Revisión final", "Final review"), L("Revisar todo junto", "Check everything together"), "pending", "claude", "hard", [], ["t3", "t4", "t5"], 0),
  ];
  const settings = { max_agents: 4, default_agent: "claude", check_cmd: "npm test", permission_mode: "auto", opencode_model: "", codex_model: "", kilo_model: "", ollama_model: "gpt-oss-colmena:20b", max_attempts: 3, review_mode: "", review_max_lines: 0, auto_assign: true, agent_easy: "opencode", agent_medium: "claude,codex", agent_hard: "claude", final_review: true, auto_install: false, install_cmd: "", play_cmd: "", chat_alerts: true, desktop_alerts: true, discord: true, discord_project: false };
  const log = [[60, L("Orquestador: 6 tareas en el tablero", "Orchestrator: 6 tasks on the board")], [31, L("Integrada: Modelo de datos y API", "Merged: Data model and API")], [12, L("Integrada: Importar desde una web", "Merged: Import from a website")]].map(([m, text]) => ({ at: now - m * 60, text }));
  const snap = { project: q.get("w") ? null : "/home/demo/recipes", branch: "main", board: { tasks, settings, next_id: 8, paused: false, night: null, unread_report: null, chat_session: "x" }, needs: [], planning: false, landing: null, live: ["t3", "t4", "orquestador"], log, chat_busy: false, play_cmd: null, playing: false, assets_running: 0 };
  const agent = (id, name, ready, install) => ({ id, name, ready, install, hint: "" });
  const agents = [agent("claude", "Claude Code", true, ""), agent("opencode", L("OpenCode · gratis", "OpenCode · free"), !q.get("w"), "npm install -g opencode-ai"), agent("kilo", L("Kilo · gratis", "Kilo · free"), false, "npm install -g @kilocode/cli"), agent("codex", "Codex · ChatGPT", true, ""), agent("local", "Local · Ollama", false, "curl -fsSL https://ollama.com/install.sh | sh")];
  const dim = "\x1b[2m", g = "\x1b[32m", r = "\x1b[31m", m = "\x1b[35m", b = "\x1b[1m", x = "\x1b[0m";
  const pty = {
    t3: `${m}●${x} ${L("Los ingredientes repetidos ya se suman. Paso las pruebas.", "Repeated ingredients now add up. Running the tests.")}\r\n\r\n${m}●${x} ${b}Edit${x}(src/shopping/merge.ts)\r\n${dim}  ⎿ ${x}${r}- items.push(next)${x}\r\n    ${g}+ const same = items.find(i => i.id === next.id)${x}\r\n    ${g}+ if (same) same.amount += next.amount${x}\r\n    ${g}+ else items.push(next)${x}\r\n\r\n${m}●${x} ${b}Bash${x}(npm test -- shopping)\r\n${dim}  ⎿ ${x}${g}✓${x} adds amounts of the same ingredient\r\n    ${g}✓${x} keeps different units apart\r\n    ${g}✓${x} 14 passed\r\n`,
    t4: `${dim}codex${x}\r\n${L("Añado el filtro por tiempo y su índice.", "Adding the time filter and its index.")}\r\n\r\n${b}exec${x} rg -n "minutes" src/api\r\n${dim}src/api/recipe.ts:12:  minutes: number;${x}\r\n\r\n${b}apply_patch${x}\r\n${g}A src/search/filters.ts${x}\r\n${g}A src/search/filters.test.ts${x}\r\n\r\n${b}exec${x} npm test -- search\r\n${g}✓ 9 passed${x}\r\n`,
    orquestador: `${dim}>${x} ${L("¿Cómo va el equipo?", "How is the team doing?")}\r\n\r\n${m}●${x} ${L("Dos tareas integradas y dos en marcha:", "Two tasks merged and two in progress:")}\r\n\r\n  ${b}${L("Lista de la compra", "Shopping list")}${x}: ${L("pasando pruebas", "running tests")}\r\n  ${b}${L("Buscador con filtros", "Search with filters")}${x}: ${L("casi listo", "almost done")}\r\n\r\n  ${L("Las traducciones empiezan cuando\r\n  acaben las dos.", "Translations start when both\r\n  are done.")}\r\n\r\n${dim}>${x} `,
  };
  const card = (id, kind, X, Y, w, more) => ({ id, kind, x: X, y: Y, w, ...more });
  const board = { name: L("Recetas", "Recipes"), view: { x: 60, y: 60, z: 1 }, links: [{ id: "l1", from: "a", to: "b", label: L("alimenta", "feeds"), color: "accent" }, { id: "l2", from: "b", to: "c", color: "accent" }], items: [
    card("h", "titulo", 0, 0, 520, { text: L("Aplicación de recetas", "Recipe app") }),
    card("a", "nota", 0, 90, 280, { color: "blue", text: L("# Importar\n- desde una URL\n- desde una foto, **más adelante**", "# Import\n- from a URL\n- from a photo, **later**") }),
    card("b", "nota", 420, 90, 280, { color: "green", text: L("# Recetas\nIngredientes con cantidad y unidad, para poder sumarlos.", "# Recipes\nIngredients with amount and unit, so they can be added up.") }),
    card("c", "tareas", 820, 90, 290, { color: "yellow", title: L("Lista de la compra", "Shopping list"), todos: [[L("Sumar cantidades", "Add up amounts"), true], [L("Agrupar por sección", "Group by aisle"), false], [L("Compartir la lista", "Share the list"), false]].map(([text, done], i) => ({ id: "k" + i, text, done })) }),
    card("d", "nota", 0, 330, 430, { color: "magenta", text: L("# Siguiente\nModo cocina: pasos grandes, pantalla siempre encendida y temporizadores.", "# Next\nCooking mode: big steps, screen always on and timers.") }),
  ] };
  const answers = { language: es ? "es" : "en", snapshot: snap, last_project: null, agents_status: agents, system_check: [], system_theme: { name: "", colors: {}, font: "", radius: 0, gap: 10, mode: "dark" }, pizarra_read: JSON.stringify({ version: 1, boards: { inicio: board } }), read_memory: "", asset_style: "", ollama_models: [], asset_jobs: [], assets_list: [], reports: [] };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: () => 1, unregisterCallback() {}, convertFileSrc: (f) => f,
    invoke: async (cmd, args) => (cmd === "pty_snapshot" ? pty[args.id] ?? "" : answers[cmd] ?? null),
  };
  localStorage.setItem("colmena.chat", q.get("v") === "pizarra" ? "0" : "1");
  if (q.get("v")) localStorage.setItem("colmena.vista", q.get("v"));
})();
