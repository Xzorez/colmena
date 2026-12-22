// The page's moving parts: the hive at the top, the live demo, the history that draws itself and the night.
// Without JavaScript, or with reduced motion, everything is shown finished.
(() => {
  const es = document.documentElement.lang === "es", i = es ? 1 : 0;
  const L = (a, b) => (es ? a : b);
  const quieto = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (s) => document.querySelector(s);
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

  $("[data-idioma]").addEventListener("click", (e) => { try { localStorage.setItem("web.idioma", e.currentTarget.dataset.idioma); } catch {} });

  /* ------------------------------------------------------------------ hive */
  const COLOR = { claude: "245,185,138", codex: "143,180,245", opencode: "143,216,224" };
  const ROSA = "245,163,199", VERDE = "159,216,164", ROJO = "240,122,140";
  const lienzo = $("#panal"), ctx = lienzo.getContext("2d"), marcha = $("#marcha");
  // Where each task lives (axial coordinates around the core), two cells away from it.
  const SITIOS = [[0, -2], [2, -2], [2, 0], [0, 2], [-2, 2]];
  let R = 60, cx = 0, cy = 0, ancho = 0, alto = 0, celdas = [], raton = null;
  let objetivo = 0, elegido = false, tareas = [], gotas = [], onda = -1, nucleo = 0, susto = 0, fase = "espera", desde = 0, ahora = 0, visible = true;

  const centro = (q, r) => [cx + R * Math.sqrt(3) * (q + r / 2), cy + R * 1.5 * r];
  const hexagono = (x, y, radio) => {
    ctx.beginPath();
    for (let k = 0; k < 6; k++) ctx.lineTo(x + radio * Math.cos((Math.PI / 3) * k + Math.PI / 6), y + radio * Math.sin((Math.PI / 3) * k + Math.PI / 6));
    ctx.closePath();
  };

  function medir() {
    const caja = lienzo.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    ancho = caja.width; alto = caja.height;
    lienzo.width = ancho * d; lienzo.height = alto * d;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const movil = innerWidth <= 820;
    R = movil ? Math.min(46, (ancho - 16) / 8.7) : clamp(ancho / 21, 50, 74);
    cx = movil ? ancho / 2 : Math.min(ancho - R * 4.9, ancho / 2 + 590 - R * 3.6);
    cy = movil ? alto - 230 : alto / 2 + 20;
    celdas = [];
    const n = Math.ceil(ancho / R) + 4;
    for (let r = -n; r <= n; r++) for (let q = -n; q <= n; q++) {
      const [x, y] = centro(q, r);
      if (x < -R || x > ancho + R || y < -R || y > alto + R) continue;
      const lejos = Math.hypot(x - cx, y - cy) / R;
      // The hive fades towards the text.
      const luz = movil ? clamp(1.1 - Math.abs(y - cy) / 300) : clamp((x - (cx - R * 6.4)) / (R * 3.4));
      celdas.push({ q, r, x, y, lejos, luz: luz * clamp(1.5 - lejos / 14, 0.25), azar: Math.random() * 6.28 });
    }
  }

  function empezar(n) {
    objetivo = n; fase = "plan"; desde = ahora; onda = 0; nucleo = 0; susto = 0; gotas = [];
    tareas = window.OBJETIVOS[n].tareas.map((t, k) => ({ ...t, sitio: SITIOS[k], estado: "nada", hecho: 0, fallada: false, abeja: null, ver: 0, marca: 0 }));
    document.querySelectorAll(".elegir button").forEach((b, k) => b.setAttribute("aria-pressed", k === n));
  }

  const RITMO = { hard: 0.17, medium: 0.23, easy: 0.31 };
  let cola = null;
  function avanzar(dt) {
    const t = ahora - desde;
    if (onda >= 0) { onda += dt * 9; if (onda > 40) onda = -1; }
    susto = Math.max(0, susto - dt * 1.4);
    if (fase === "plan" && t > 1.3) {
      tareas.forEach((x, k) => { if (t > 1.3 + k * 0.22) { x.estado = x.estado === "nada" ? "espera" : x.estado; } });
      if (t > 2.9) fase = "trabajo";
    }
    for (const x of tareas) {
      if (x.estado !== "nada") x.ver = Math.min(1, x.ver + dt * 2.5);
      x.marca = Math.max(0, x.marca - dt);
      const [tx, ty] = centro(...x.sitio);
      if (fase === "trabajo" && x.estado === "espera" && x.tras.every((d) => tareas.find((o) => o.id === d).estado === "hecha") && tareas.filter((o) => o.estado === "vuelo" || o.estado === "trabajo").length < 3) {
        x.estado = "vuelo";
        const a = Math.atan2(ty - cy, tx - cx);
        x.abeja = { x: tx + Math.cos(a) * R * 7, y: ty + Math.sin(a) * R * 7, a: 0, rastro: [] };
      }
      if (x.abeja) {
        const b = x.abeja; b.a += dt * 3.4;
        const px = tx + Math.cos(b.a) * R * 0.62, py = ty + Math.sin(b.a * 1.3) * R * 0.56;
        const f = 1 - Math.exp(-dt * (x.estado === "vuelo" ? 2.6 : 7));
        b.x += (px - b.x) * f; b.y += (py - b.y) * f;
        b.rastro.push([b.x, b.y]); if (b.rastro.length > 22) b.rastro.shift();
        if (x.estado === "vuelo" && Math.hypot(b.x - tx, b.y - ty) < R) x.estado = "trabajo";
      }
      if (x.estado === "trabajo") {
        x.hecho = Math.min(1, x.hecho + dt * RITMO[x.dif]);
        if (x.hecho === 1) { x.estado = "lista"; }
      }
      if (x.estado === "lista" && !cola) { cola = x; gotas.push({ x, p: 0 }); }
    }
    for (const g of gotas) {
      g.p += dt * 1.15;
      if (g.p < 1) continue;
      cola = null; g.fin = true;
      if (g.x.falla && !g.x.fallada) { g.x.fallada = true; g.x.hecho = 0.35; g.x.estado = "trabajo"; g.x.marca = 2.4; susto = 1; }
      else { g.x.estado = "hecha"; g.x.abeja = null; nucleo += 1 / tareas.length; onda = 0; }
    }
    gotas = gotas.filter((g) => !g.fin);
    if (fase === "trabajo" && tareas.every((x) => x.estado === "hecha")) { fase = "fin"; desde = ahora; onda = 0; }
    if (fase === "fin" && ahora - desde > 7 && !elegido) empezar((objetivo + 1) % window.OBJETIVOS.length);
    contar();
  }

  function contar() {
    const hechas = tareas.filter((x) => x.estado === "hecha").length, activos = tareas.filter((x) => ["vuelo", "trabajo"].includes(x.estado)).length;
    const rota = tareas.find((x) => x.marca > 0);
    const texto = fase === "plan" ? L("Dividiendo el objetivo en tareas…", "Splitting the goal into tasks…")
      : fase === "fin" ? L("Todo integrado. El push es tuyo.", "All merged. The push is yours.")
      : rota ? L(`${rota.titulo[1]}: falla una prueba, vuelve a su agente`, `${rota.titulo[0]}: a test fails, back to its agent`)
      : L(`${activos} ${activos === 1 ? "agente trabajando" : "agentes trabajando"} · ${hechas} de ${tareas.length} integradas`, `${activos} ${activos === 1 ? "agent" : "agents"} working · ${hechas} of ${tareas.length} merged`);
    if (marcha.textContent !== texto) marcha.textContent = texto;
  }

  function rotulo(texto, x, y, color) {
    const palabras = texto.split(" "), lineas = [""];
    ctx.font = `600 ${Math.max(10, R * 0.215)}px "JetBrains Mono", monospace`;
    for (const p of palabras) {
      const prueba = (lineas.at(-1) + " " + p).trim();
      if (ctx.measureText(prueba).width > R * 1.52 && lineas.at(-1)) lineas.push(p); else lineas[lineas.length - 1] = prueba;
    }
    ctx.fillStyle = color; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const paso = R * 0.29;
    lineas.forEach((l, k) => ctx.fillText(l, x, y + (k - (lineas.length - 1) / 2) * paso));
  }
  /** A cell with honey up to `nivel`. */
  function llenar(x, y, nivel, color, fuerza) {
    ctx.save(); hexagono(x, y, R - 4); ctx.clip();
    const sup = y + R - nivel * 2 * R;
    ctx.beginPath(); ctx.moveTo(x - R, y + R);
    for (let k = -R; k <= R; k += 6) ctx.lineTo(x + k, sup + (nivel < 1 && nivel > 0 ? Math.sin(k / 13 + ahora * 3) * 2.5 : -R * 0.1));
    ctx.lineTo(x + R, y + R); ctx.closePath();
    ctx.fillStyle = `rgba(${color},${fuerza})`; ctx.fill(); ctx.restore();
  }

  function pintar() {
    ctx.clearRect(0, 0, ancho, alto);
    ctx.lineWidth = 1;
    for (const c of celdas) {
      let a = 0.17 + 0.05 * Math.sin(ahora * 0.9 + c.azar);
      if (onda >= 0) a += 0.5 * Math.exp(-((c.lejos / 1.73 - onda) ** 2) / 1.6) * clamp(1 - onda / 16);
      if (fase === "fin") a += 0.1;
      let cerca = 0;
      if (raton) cerca = clamp(1 - Math.hypot(c.x - raton[0], c.y - raton[1]) / (R * 3));
      a = (a + cerca * 0.45) * Math.max(c.luz, cerca * 0.5);
      if (a < 0.012) continue;
      hexagono(c.x, c.y, R - 3);
      ctx.strokeStyle = `rgba(${ROSA},${a})`; ctx.stroke();
      if (cerca > 0.55) { ctx.fillStyle = `rgba(${ROSA},${(cerca - 0.55) * 0.2})`; ctx.fill(); }
    }
    // The core: your main branch.
    const late = 1 + 0.015 * Math.sin(ahora * 2.2);
    ctx.shadowColor = `rgba(${susto > 0 ? ROJO : ROSA},0.9)`; ctx.shadowBlur = 26 + nucleo * 30;
    hexagono(cx, cy, (R - 3) * late); ctx.fillStyle = "#14101a"; ctx.fill(); ctx.shadowBlur = 0;
    llenar(cx, cy, nucleo, ROSA, 0.85);
    if (susto > 0) { hexagono(cx, cy, R - 4); ctx.fillStyle = `rgba(${ROJO},${susto * 0.55})`; ctx.fill(); }
    hexagono(cx, cy, (R - 3) * late); ctx.lineWidth = 2; ctx.strokeStyle = `rgb(${susto > 0.05 ? ROJO : ROSA})`; ctx.stroke();
    rotulo("main", cx, cy, nucleo > 0.55 ? "#1b0d14" : "#f2f2f8");

    for (const x of tareas) {
      if (x.ver <= 0) continue;
      const [tx, ty] = centro(...x.sitio), color = COLOR[x.agente], hecha = x.estado === "hecha";
      ctx.globalAlpha = x.ver;
      const radio = (R - 3) * (0.7 + 0.3 * (1 - (1 - x.ver) ** 3));
      hexagono(tx, ty, radio); ctx.fillStyle = "#101016"; ctx.fill();
      llenar(tx, ty, x.hecho, hecha ? VERDE : color, hecha ? 0.2 : 0.42);
      hexagono(tx, ty, radio); ctx.lineWidth = 2;
      const trazo = x.marca > 0 ? ROJO : hecha ? VERDE : color;
      ctx.strokeStyle = `rgba(${trazo},${x.estado === "espera" ? 0.45 : 1})`;
      if (x.estado === "espera") ctx.setLineDash([5, 6]);
      ctx.stroke(); ctx.setLineDash([]);
      rotulo(x.titulo[i], tx, ty, x.estado === "espera" ? "rgba(242,242,248,0.6)" : "#f2f2f8");
      ctx.globalAlpha = 1;
    }
    for (const g of gotas) {
      const [ax, ay] = centro(...g.x.sitio), p = g.p * g.p * (3 - 2 * g.p);
      for (let k = 0; k < 7; k++) {
        const u = clamp(p - k * 0.035), lado = 13 - k * 1.5;
        ctx.fillStyle = `rgba(${COLOR[g.x.agente]},${1 - k / 7})`;
        ctx.fillRect(ax + (cx - ax) * u - lado / 2, ay + (cy - ay) * u - lado / 2, lado, lado);
      }
    }
    for (const x of tareas) if (x.abeja) {
      const b = x.abeja, color = COLOR[x.agente];
      b.rastro.forEach(([px, py], k) => { ctx.fillStyle = `rgba(${color},${(k / b.rastro.length) * 0.35})`; ctx.fillRect(px - 2, py - 2, 4, 4); });
      ctx.shadowColor = `rgb(${color})`; ctx.shadowBlur = 14; ctx.fillStyle = `rgb(${color})`; ctx.fillRect(b.x - 5, b.y - 5, 10, 10); ctx.shadowBlur = 0;
    }
  }

  const caja = $(".elegir");
  window.OBJETIVOS.forEach((o, n) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = o.corto[i]; b.title = o.texto[i];
    b.addEventListener("click", () => { elegido = true; cola = null; empezar(n); if (quieto) terminar(); });
    caja.append(b);
  });
  const terminar = () => {
    tareas.forEach((x) => Object.assign(x, { estado: "hecha", hecho: 1, ver: 1 })); nucleo = 1; fase = "fin"; onda = -1; contar(); pintar();
  };
  medir(); empezar(0);
  addEventListener("resize", () => { medir(); pintar(); });
  document.fonts?.ready.then(pintar);
  if (quieto) terminar();
  else {
    const portada = $(".portada");
    portada.addEventListener("pointermove", (e) => { const c = lienzo.getBoundingClientRect(); raton = [e.clientX - c.left, e.clientY - c.top]; });
    portada.addEventListener("pointerleave", () => (raton = null));
    new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(portada);
    let antes = performance.now();
    const cuadro = (n) => {
      const dt = Math.min(0.05, (n - antes) / 1000); antes = n;
      if (visible) { ahora += dt; avanzar(dt); pintar(); }
      requestAnimationFrame(cuadro);
    };
    requestAnimationFrame(cuadro);
  }

  /* ------------------------------------------------------- the real interface */
  function incrustar(marco, src, titulo) {
    const f = document.createElement("iframe");
    f.src = src; f.title = titulo;
    new ResizeObserver(() => { f.style.transform = `scale(${marco.clientWidth / 1560})`; }).observe(marco);
    f.style.opacity = 0;
    f.addEventListener("load", () => setTimeout(() => { f.style.opacity = 1; marco.querySelectorAll("img, button").forEach((x) => x.remove()); }, 350));
    marco.append(f);
  }
  const demo = $("[data-demo]"), ancha = matchMedia("(min-width: 1041px)");
  if (ancha.matches) new IntersectionObserver((v, o) => {
    if (!v[0].isIntersecting) return;
    o.disconnect(); incrustar(demo, demo.dataset.demo + objetivo, L("Demostración de Colmena", "Colmena demo"));
  }, { rootMargin: "0px 0px -15% 0px" }).observe(demo);
  const pizarra = $("[data-pizarra]");
  pizarra.querySelector("button").addEventListener("click", () => incrustar(pizarra, pizarra.dataset.pizarra, L("Pizarra de Colmena", "Colmena whiteboard")));

  /* ------------------------------------------------- history and night, by scroll */
  if (quieto) return;
  const filas = [...document.querySelectorAll(".grafo li")];
  for (const f of filas) {
    const s = f.querySelector("svg"), guia = s.cloneNode(true);
    guia.classList.add("guia"); s.classList.add("dibujo"); s.before(guia);
  }
  const noche = $("#noche"), reloj = $(".reloj"), cifra = $(".cifra"), sucesos = [...document.querySelectorAll(".sucesos li")];
  noche.classList.add("pasa");
  const alBajar = () => {
    const punta = innerHeight * 0.68;
    for (const f of filas) {
      const c = f.getBoundingClientRect(), p = clamp((punta - c.top) / c.height);
      f.style.setProperty("--p", p);
      f.classList.toggle("falta", p < 0.5);
    }
    const c = noche.getBoundingClientRect(), t = clamp(-c.top / (c.height - innerHeight) * 1.12);
    if (c.top > innerHeight || c.bottom < 0) return;
    const h = 23 + t * 8.5, min = Math.floor(h * 60);
    noche.style.setProperty("--t", t);
    reloj.textContent = `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
    cifra.textContent = `$${(t * 3.4).toFixed(2)} / $5`;
    sucesos.forEach((s) => s.classList.toggle("falta", h < Number(s.dataset.h)));
  };
  let pedido = false;
  const pedir = () => { if (!pedido) { pedido = true; requestAnimationFrame(() => { pedido = false; alBajar(); }); } };
  addEventListener("scroll", pedir, { passive: true }); addEventListener("resize", pedir); alBajar();
})();
