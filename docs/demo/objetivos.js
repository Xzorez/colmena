// The example goals of the website: the hive at the top and the live demo play the same ones. Texts: [English, Spanish].
window.OBJETIVOS = [
  {
    proyecto: "recipes",
    corto: ["A recipe app", "Una app de recetas"],
    texto: ["Add a shopping list, search filters and four languages", "Añade una lista de la compra, filtros de búsqueda y cuatro idiomas"],
    tareas: [
      { id: "t1", titulo: ["Shopping list", "Lista de la compra"], que: ["Add up ingredients from several recipes", "Sumar ingredientes de varias recetas"], dif: "hard", agente: "claude", archivos: ["src/shopping/"], tras: [], codigo: ["const same = items.find(i => i.id === next.id)", "if (same) same.amount += next.amount", "else items.push(next)"], pruebas: ["adds amounts of the same ingredient", "keeps different units apart"] },
      { id: "t2", titulo: ["Search filters", "Filtros de búsqueda"], que: ["By time, diet and ingredients", "Por tiempo, dieta e ingredientes"], dif: "medium", agente: "codex", archivos: ["src/search/"], tras: [], codigo: ["export const quick = (r) => r.minutes <= 30", "return recipes.filter(r => rules.every(f => f(r)))"], pruebas: ["filters by time", "combines two filters"], falla: "combines two filters" },
      { id: "t3", titulo: ["Text catalog", "Catálogo de textos"], que: ["Take every text out of the code", "Sacar todos los textos del código"], dif: "easy", agente: "opencode", archivos: ["src/i18n/"], tras: [], codigo: ["export const t = (key) => texts[lang][key] ?? key"], pruebas: ["falls back to the key"] },
      { id: "t4", titulo: ["Four languages", "Cuatro idiomas"], que: ["English, Spanish, French and German", "Inglés, español, francés y alemán"], dif: "easy", agente: "opencode", archivos: ["locales/"], tras: ["t3"], codigo: ['"shopping.title": "Lista de la compra",', '"search.quick": "Menos de 30 minutos",'], pruebas: ["no language misses a text"] },
      { id: "t5", titulo: ["Share the list", "Compartir la lista"], que: ["A link that opens the list", "Un enlace que abre la lista"], dif: "medium", agente: "codex", archivos: ["src/share/"], tras: ["t1"], codigo: ["const link = `${origin}/list/${encode(items)}`"], pruebas: ["opens the same list"] },
    ],
  },
  {
    proyecto: "comet",
    corto: ["A space game", "Un juego espacial"],
    texto: ["A boss every five levels, sound effects and a pause menu", "Un jefe cada cinco niveles, efectos de sonido y menú de pausa"],
    tareas: [
      { id: "t1", titulo: ["Boss fights", "Combates de jefe"], que: ["Three phases and a weak point", "Tres fases y un punto débil"], dif: "hard", agente: "claude", archivos: ["game/boss.gd"], tras: [], codigo: ["if health < max_health * 0.3:", "    phase = Phase.RAGE", "    fire_rate *= 1.8"], pruebas: ["changes phase below 30 %", "only the core takes damage"], falla: "only the core takes damage" },
      { id: "t2", titulo: ["Sound effects", "Efectos de sonido"], que: ["Shots, hits and explosions", "Disparos, golpes y explosiones"], dif: "medium", agente: "codex", archivos: ["audio/"], tras: [], codigo: ["player.pitch_scale = randf_range(0.95, 1.05)", "player.play()"], pruebas: ["never plays more than 12 at once"] },
      { id: "t3", titulo: ["Pause menu", "Menú de pausa"], que: ["Resume, volume and quit", "Seguir, volumen y salir"], dif: "easy", agente: "opencode", archivos: ["ui/pause.tscn"], tras: [], codigo: ["get_tree().paused = not get_tree().paused"], pruebas: ["pauses enemies too"] },
      { id: "t4", titulo: ["Boss music", "Música del jefe"], que: ["Fades in when the boss arrives", "Entra poco a poco al llegar el jefe"], dif: "easy", agente: "opencode", archivos: ["audio/music.gd"], tras: ["t1", "t2"], codigo: ["tween.tween_property(boss_track, \"volume_db\", 0.0, 1.5)"], pruebas: ["goes back after the fight"] },
      { id: "t5", titulo: ["Level curve", "Curva de niveles"], que: ["Harder, but fair, up to level 30", "Más difícil, pero justo, hasta el nivel 30"], dif: "medium", agente: "codex", archivos: ["data/levels.json"], tras: ["t1"], codigo: ['{ "level": 15, "enemies": 24, "boss": true }'], pruebas: ["every fifth level has a boss"] },
    ],
  },
  {
    proyecto: "little-shop",
    corto: ["An online shop", "Una tienda online"],
    texto: ["Gift cards, a faster checkout and order emails", "Tarjetas regalo, un pago más rápido y correos de pedido"],
    tareas: [
      { id: "t1", titulo: ["Gift cards", "Tarjetas regalo"], que: ["Buy, redeem and check the balance", "Comprar, canjear y ver el saldo"], dif: "hard", agente: "claude", archivos: ["app/gift_cards/"], tras: [], codigo: ["with transaction.atomic():", "    card.balance -= amount", "    card.save()"], pruebas: ["never goes below zero", "two payments at once"], falla: "two payments at once" },
      { id: "t2", titulo: ["Faster checkout", "Pago más rápido"], que: ["One page instead of four", "Una página en vez de cuatro"], dif: "medium", agente: "codex", archivos: ["app/checkout/"], tras: [], codigo: ["orders = Order.objects.select_related(\"customer\")", "return render(request, \"checkout.html\", ctx)"], pruebas: ["pays with 3 queries, not 41"] },
      { id: "t3", titulo: ["Order emails", "Correos de pedido"], que: ["Received, sent and delivered", "Recibido, enviado y entregado"], dif: "easy", agente: "opencode", archivos: ["app/emails/"], tras: [], codigo: ["send_mail(subject, body, SHOP, [order.email])"], pruebas: ["sends one email per change"] },
      { id: "t4", titulo: ["Card by email", "Tarjeta por correo"], que: ["The gift card arrives with its code", "La tarjeta llega con su código"], dif: "easy", agente: "opencode", archivos: ["app/emails/gift.html"], tras: ["t1", "t3"], codigo: ["<strong>{{ card.code }}</strong>"], pruebas: ["shows the code once"] },
      { id: "t5", titulo: ["Pay with a card", "Pagar con tarjeta"], que: ["Use a gift card in the checkout", "Usar una tarjeta regalo al pagar"], dif: "medium", agente: "codex", archivos: ["app/checkout/pay.py"], tras: ["t1", "t2"], codigo: ["left = total - min(total, card.balance)"], pruebas: ["pays the rest another way"] },
    ],
  },
];
