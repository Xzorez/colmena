// A made-up project in place of the Rust side. Still for the README screenshots (capturar.sh); with ?vivo=<goal>
// (needs objetivos.js) a whole team works on the example goals: nothing runs for real.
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
  const callbacks = new Map(), listeners = {};
  const emit = (event, payload) => (listeners[event] ?? []).forEach((id) => callbacks.get(id)?.({ event, id, payload }));
  const commands = q.has("vivo") ? live() : {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(fn) { const id = callbacks.size + 1; callbacks.set(id, fn); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc: (f) => f,
    async invoke(cmd, args) {
      if (cmd === "plugin:event|listen") { (listeners[args.event] ??= []).push(args.handler); return args.handler; }
      if (commands[cmd]) return commands[cmd](args);
      return cmd === "pty_snapshot" ? pty[args.id] ?? "" : answers[cmd] ?? null;
    },
  };
  localStorage.setItem("colmena.chat", q.get("v") === "pizarra" ? "0" : "1");
  if (q.get("v")) localStorage.setItem("colmena.vista", q.get("v"));

  /** The simulated team: a small clock moves the tasks along, like the Rust engine would. */
  function live() {
    const i = es ? 1 : 0, STEP = 100, brand = { claude: `${m}●${x} `, codex: `${dim}codex${x} `, opencode: `\x1b[36m▌${x} ` };
    let goal, jobs = [], queue = [], timers = [], planAt = 0, landAt = 0, over = false, clock = 0;
    const board = snap.board, find = (id) => board.tasks.find((t) => t.id === id);
    const send = () => emit("snapshot", structuredClone(snap));
    const write = (id, text) => { pty[id] = (pty[id] ?? "") + text; emit("pty", { id, data: text }); };
    const note = (text) => { snap.log = [{ at: Math.floor(Date.now() / 1000), text }, ...snap.log].slice(0, 40); };
    const later = (ms, fn) => timers.push([clock + ms, fn]);
    /** Text that appears little by little. */
    const type = (id, text, done) => {
      const parts = text.match(/\x1b\[\d+m|\r\n|\S+\s*|\s+/g) ?? [];
      const next = () => { if (!parts.length) return done?.(); write(id, parts.splice(0, 2).join("")); later(STEP, next); };
      next();
    };
    const say = (text) => { snap.chat_busy = true; type("orquestador", `${m}●${x} ${text}\r\n\r\n`, () => { snap.chat_busy = false; send(); }); };
    const wait = (ms) => ({ ms });
    const script = (t, fix) => {
      const p = brand[t.agente], file = t.archivos[0] ?? goal.proyecto;
      const tests = [`${b}$ test ${file}${x}\r\n`, wait(900), ...t.pruebas.map((n) => `${g}  ✓${x} ${n}\r\n`)];
      if (fix) return [`\r\n${r}${L("La comprobación falló al integrarla:", "The check failed after merging it:")}${x}\r\n${r}  ✗ ${t.falla}${x}\r\n\r\n`, wait(900), `${p}${L("Ya lo veo: falta un caso. Lo arreglo.", "I see it: one case is missing. Fixing it.")}\r\n`, wait(1200), `${g}  + ${t.codigo.at(-1)}${x}\r\n`, wait(500), ...tests];
      if (t.id === "fin") return [`${p}${L("Miro los cambios de todo el equipo, juntos.", "Looking at the whole team's changes, together.")}\r\n\r\n`, wait(1500), `${dim}git diff main~${jobs.length - 1}${x}\r\n`, wait(1500), `\r\n${p}${L("Encajan. Paso todas las pruebas.", "They fit. Running every test.")}\r\n`, ...tests];
      return [`${p}${t.que[i]}.\r\n\r\n`, wait(700), `${dim}${L("Leo", "Reading")} ${file}${x}\r\n`, wait(1100), `\r\n${p}${L("Escribo el cambio.", "Writing the change.")}\r\n`, wait(500), ...t.codigo.flatMap((c) => [`${g}  + ${c}${x}\r\n`, wait(450)]), `\r\n${p}${L("Paso sus pruebas.", "Running its tests.")}\r\n`, ...tests];
    };
    const play = (t, lines, done) => {
      const next = () => {
        const task = find(t.id);
        if (!lines.length || !task) return done();
        const line = lines.shift();
        task.usage.output += 900; task.usage.input += 2600; task.usage.cache_read += 21000; task.active_ms += 26000;
        if (t.agente === "claude") task.usage.cost += 0.04;
        line.ms ? later(line.ms * (t.dif === "hard" ? 1.35 : 1), next) : type(t.id, line, next);
      };
      next();
    };
    const start = (t, fix) => {
      const task = find(t.id);
      task.status = "running"; task.note = ""; snap.live.push(t.id); send();
      play(t, script(t, fix), () => {
        snap.live = snap.live.filter((l) => l !== t.id);
        if (!find(t.id)) return send();
        find(t.id).status = "delivered"; queue.push(t); send();
      });
    };
    const begin = (g) => {
      goal = g; over = false; queue = []; timers = []; landAt = 0; jobs = structuredClone(g.tareas);
      snap.project = `/home/demo/${g.proyecto}`; board.tasks = []; snap.live = ["orquestador"]; snap.landing = null; snap.needs = []; snap.planning = true;
      for (const j of jobs) delete pty[j.id];
      delete pty.fin;
      pty.orquestador ??= "";
      note(L("Planificando: ", "Planning: ") + g.texto[i]);
      planAt = clock + 2600; send();
      say(L("Leo el proyecto y lo divido en tareas.", "Reading the project and splitting it into tasks."));
    };
    const planned = () => {
      planAt = 0; snap.planning = false;
      board.tasks = jobs.map((t) => ({ ...task(t.id, t.titulo[i], t.que[i], "pending", t.agente, t.dif, t.archivos, t.tras, 0), active_ms: 0 }));
      const review = { id: "fin", titulo: ["Final review", "Revisión final"], que: ["Look at the whole result with fresh eyes", "Mirar el resultado completo con ojos nuevos"], dif: "hard", agente: "claude", archivos: [], tras: jobs.map((t) => t.id), codigo: [], pruebas: L("todo encaja|sin errores en la consola", "everything fits together|no errors in the console").split("|") };
      jobs.push(review);
      board.tasks.push({ ...task("fin", review.titulo[i], review.que[i], "pending", "claude", "hard", [], review.tras, 0), active_ms: 0, final_review: true });
      note(L(`${jobs.length} tareas en el tablero`, `${jobs.length} tasks on the board`)); send();
      say(L("Listo. Las que no se pisan empiezan ya, a la vez.", "Done. The ones that don't overlap start now, side by side."));
    };
    const land = () => {
      if (landAt && clock >= landAt) {
        const t = queue.shift(), task = find(t.id);
        landAt = 0; snap.landing = null;
        if (!task) return send();
        if (t.falla && !task.attempts) {
          task.attempts = 1; note(L(`Devuelta a su agente: ${task.title}`, `Returned to its agent: ${task.title}`));
          say(L(`«${task.title}» rompe una prueba. La integración está deshecha y su agente ya lo sabe.`, `“${task.title}” breaks a test. The merge is undone and its agent knows.`));
          task.note = L("La comprobación falló tras integrarla", "The check failed after merging it");
          return start(t, true);
        }
        task.status = "landed"; task.note = ""; note(L(`Integrada: ${task.title}`, `Merged: ${task.title}`)); send();
      } else if (!landAt && queue.length) {
        const task = find(queue[0].id);
        if (!task) return void queue.shift();
        task.status = "landing"; task.note = L("Ejecutando la comprobación…", "Running the check…"); snap.landing = task.id; landAt = clock + 1900; send();
      }
    };
    setInterval(() => {
      if (board.paused || document.hidden) return;
      clock += STEP;
      const due = timers.filter(([at]) => at <= clock);
      timers = timers.filter(([at]) => at > clock);
      due.forEach(([, fn]) => fn());
      if (planAt && clock >= planAt) return planned();
      if (!goal || planAt || over) return;
      land();
      for (const t of jobs) {
        const task = find(t.id), ready = t.tras.every((d) => !find(d) || find(d).status === "landed");
        if (task?.status === "pending" && ready && snap.live.length - 1 < Math.min(3, board.settings.max_agents)) start(t);
      }
      if (board.tasks.length && board.tasks.every((t) => t.status === "landed")) {
        over = true; note(L("Objetivo terminado", "Goal finished")); send();
        say(L("Todo integrado y revisado. El push es tuyo. ¿Otro objetivo? Escríbelo a la izquierda.", "Everything is merged and reviewed. The push is yours. Another goal? Write it on the left."));
        parent.postMessage("colmena:terminado", "*");
      }
    }, STEP);
    snap.log = []; pty.orquestador = "";
    const goals = window.OBJETIVOS;
    const drop = ({ id }) => { board.tasks = board.tasks.filter((t) => t.id !== id); jobs = jobs.filter((t) => t.id !== id); snap.live = snap.live.filter((l) => l !== id); send(); };
    let typed = "";
    setTimeout(() => begin(goals[Number(q.get("vivo"))] ?? goals[0]), 900);
    return {
      plan({ objective }) {
        const known = goals.find((g) => g.texto[i] === objective), other = goals[(goals.indexOf(goal) + 1) % goals.length];
        begin(known ?? other);
        if (!known) say(L(`Esto es una demostración y solo se sabe tres objetivos, así que haré este: ${other.texto[i]}.`, `This is a demo and only knows three goals, so I'll do this one: ${other.texto[i]}.`));
      },
      set_paused({ paused }) { board.paused = paused; send(); },
      update_settings({ settings: s }) { board.settings = s; send(); },
      set_task_agent({ id, agent: a }) { const t = find(id); if (t) t.agent = a; send(); },
      cancel_task: drop, remove_task: drop,
      task_diff({ id }) { const t = jobs.find((j) => j.id === id); return t ? `diff --git a/${t.archivos[0]} b/${t.archivos[0]}\n@@ -1,2 +1,${t.codigo.length + 2} @@\n${t.codigo.map((c) => "+" + c).join("\n")}\n` : ""; },
      pty_write({ id, data }) {
        if (id !== "orquestador") return;
        for (const c of data) {
          if (c === "\r") { write(id, "\r\n\r\n"); if (typed.trim()) say(L("En la Colmena de verdad aquí te contesta Claude, que sabe cómo va cada tarea. En esta demostración no hay nadie.", "In the real Colmena, Claude answers here and knows how every task is going. In this demo there is nobody.")); typed = ""; }
          else if (c === "\x7f") { if (typed) { typed = typed.slice(0, -1); write(id, "\b \b"); } }
          else if (c >= " ") { typed += c; write(id, c); }
        }
      },
    };
  }
})();
