// SPDX-License-Identifier: MIT

"use strict";

const api = () => window.go.main.App;

// Il sistema, subito (lo script è in fondo al body, prima del primo disegno):
// lo spazio a sinistra della barra serve ai semafori della finestra di macOS
// (TitleBarHiddenInset) e su Windows e Linux restava vuoto.
const piattaforma = navigator.platform.toLowerCase().includes("mac") ? "darwin"
  : navigator.platform.toLowerCase().includes("win") ? "windows" : "linux";
document.documentElement.dataset.os = piattaforma;

const state = {
  profiles: [],
  selection: new Set(),
  statuses: {}, // id -> "running" | "success" | "failed" | "partial"
  windowBusy: false, // verifica o esecuzione in-finestra (eventi run:busy)
  jobsBusy: false,   // job staccati vivi (derivato dal disco)
  editingId: null,
  sortMode: localStorage.getItem("sortMode") || "tag", // "tag" | "manual"
  logOpen: false,
  jobs: [],
  jobOfProfile: {},
  eventStatuses: {}, // dagli eventi run:status (solo modalità in-finestra)
};

const $ = (id) => document.getElementById(id);

// ---- lingua: italiano, inglese, spagnolo -----------------------------------
// Testi scritti accanto alle tre versioni: t("italiano", "english", "español").
// I testi fissi della pagina hanno data-en/data-es (e data-title-*, data-ph-*):
// l'italiano è quello già scritto nell'HTML.

const LINGUE = ["it", "en", "es"];
state.lang = "it";
const t = (it, en, es) => (state.lang === "en" ? en : state.lang === "es" ? es : it);

function systemLanguage() {
  const l = (navigator.language || "").toLowerCase();
  return l.startsWith("it") ? "it" : l.startsWith("es") ? "es" : "en";
}

function applyStaticTexts() {
  document.documentElement.lang = state.lang;
  const pick = (el, key, read, write) => {
    const it = key + "It";
    if (el.dataset[it] === undefined) el.dataset[it] = read();
    write(state.lang === "it" ? el.dataset[it] : el.dataset[key + state.lang[0].toUpperCase() + state.lang[1]]);
  };
  for (const el of document.querySelectorAll("[data-en]")) {
    if (el.dataset.it === undefined) el.dataset.it = el.innerHTML;
    el.innerHTML = el.dataset[state.lang] ?? el.dataset.it;
  }
  for (const el of document.querySelectorAll("[data-title-en]")) {
    pick(el, "title", () => el.title, (v) => { el.title = v; });
  }
  for (const el of document.querySelectorAll("[data-ph-en]")) {
    pick(el, "ph", () => el.placeholder, (v) => { el.placeholder = v; });
  }
  $("btn-lang").textContent = state.lang.toUpperCase();
}

// ---- helpers ---------------------------------------------------------------

// Profiles may come from a 1.x file (single source/destination) or the new
// schema (sources/destinations arrays); normalize to arrays everywhere.
function normalize(p) {
  if (!Array.isArray(p.sources) || p.sources.length === 0) {
    p.sources = p.source ? [p.source] : [];
  }
  if (!Array.isArray(p.destinations) || p.destinations.length === 0) {
    p.destinations = p.destination ? [p.destination] : [];
  }
  return p;
}

function setProfiles(list) {
  state.profiles = (list || []).map(normalize);
}

function tags() {
  const seen = new Set();
  for (const p of state.profiles) if (p.tag) seen.add(p.tag);
  return [...seen].sort((a, b) => a.localeCompare(b));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let bannerTimer = null;
function showBanner(msg, isError) {
  const b = $("banner");
  b.textContent = msg;
  b.className = "banner" + (isError ? " error" : "");
  b.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { b.hidden = true; }, 6000);
}

// askConfirm shows the shared confirmation dialog and resolves to null when the
// user backs out, or to { checked } when they go ahead — checked being the
// state of the optional extra switch (used for --delete on a restore).
//
// Every caller is about to do something that can destroy data, so the dialog
// always spells out the actual paths involved instead of a generic "are you
// sure": the mistake to prevent is restoring the right way onto the wrong
// folder, and only the paths reveal that.
function askConfirm({ title, bodyHtml, confirmLabel, checkboxLabel }) {
  return new Promise((resolve) => {
    const overlay = $("confirm");
    const check = $("confirm-check");
    const checkInput = $("confirm-check-input");

    $("confirm-title").textContent = title;
    $("confirm-body").innerHTML = bodyHtml;
    $("confirm-ok").textContent = confirmLabel;

    checkInput.checked = false;
    check.hidden = !checkboxLabel;
    if (checkboxLabel) $("confirm-check-label").textContent = checkboxLabel;

    const done = (result) => {
      overlay.hidden = true;
      $("confirm-ok").removeEventListener("click", onOk);
      $("confirm-cancel").removeEventListener("click", onCancel);
      overlay.removeEventListener("click", onBackdrop);
      // must match the capture flag used when adding, or it is not removed
      document.removeEventListener("keydown", onKey, true);
      resolve(result);
    };
    const onOk = () => done({ checked: checkInput.checked });
    const onCancel = () => done(null);
    const onBackdrop = (e) => { if (e.target === overlay) done(null); };
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      // This dialog can sit on top of the editor: stop the editor's own
      // Escape handler from closing that too.
      e.stopPropagation();
      done(null);
    };

    $("confirm-ok").addEventListener("click", onOk);
    $("confirm-cancel").addEventListener("click", onCancel);
    overlay.addEventListener("click", onBackdrop);
    // capture phase, so it runs before the editor's keydown listener
    document.addEventListener("keydown", onKey, true);

    overlay.hidden = false;
    $("confirm-cancel").focus();
  });
}


// ---- pCloud ---------------------------------------------------------------------
// The password is asked here and sent to the backend, which keeps it in memory
// for the session. A run that needs it fails first with "pcloud-login:user@host";
// withLogin turns that into the dialog and tries again.

async function withLogin(fn) {
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      const m = /pcloud-login:(\S+)/.exec(String(e));
      if (!m) throw e;
      if (!(await askPCloudLogin(m[1]))) return;
    }
  }
}

function askPCloudLogin(userHost) {
  return new Promise((resolve) => {
    const overlay = $("pclogin-modal");
    const pw = $("pl-password");
    const err = $("pl-error");
    const ok = $("pl-ok");
    $("pl-who").textContent = userHost;
    pw.value = "";
    err.hidden = true;
    ok.disabled = false;
    ok.textContent = t("Accedi", "Log in", "Acceder");

    const done = (result) => {
      overlay.hidden = true;
      pw.value = "";
      ok.removeEventListener("click", onOk);
      $("pl-cancel").removeEventListener("click", onCancel);
      pw.removeEventListener("keydown", onEnter);
      resolve(result);
    };
    const onOk = async () => {
      if (!pw.value) return;
      ok.disabled = true;
      ok.textContent = t("Verifica…", "Checking…", "Comprobando…");
      err.hidden = true;
      try {
        const warn = await api().PCloudLogin(userHost, pw.value, $("pl-remember").checked);
        if (warn) showBanner(warn, true);
        done(true);
      } catch (e) {
        err.textContent = String(e).replace(/^Error:\s*/, "");
        err.hidden = false;
        ok.disabled = false;
        ok.textContent = t("Accedi", "Log in", "Acceder");
      }
    };
    const onCancel = () => done(false);
    const onEnter = (e) => { if (e.key === "Enter") onOk(); if (e.key === "Escape") onCancel(); };

    ok.addEventListener("click", onOk);
    $("pl-cancel").addEventListener("click", onCancel);
    pw.addEventListener("keydown", onEnter);
    overlay.hidden = false;
    pw.focus();
  });
}

// Resolves with the stored destination string, or null if cancelled.
function askPCloudFolder() {
  return new Promise((resolve) => {
    const overlay = $("pcloud-modal");
    const email = $("pc-email");
    const folder = $("pc-folder");
    const err = $("pc-error");
    err.hidden = true;

    const done = (result) => {
      overlay.hidden = true;
      $("pc-ok").removeEventListener("click", onOk);
      $("pc-cancel").removeEventListener("click", onCancel);
      $("pc-forget").removeEventListener("click", onForget);
      resolve(result);
    };
    const onOk = async () => {
      try {
        done(await api().PCloudSpec($("pc-region").value, email.value, folder.value));
      } catch (e) {
        err.textContent = String(e).replace(/^Error:\s*/, "");
        err.hidden = false;
      }
    };
    const onCancel = () => done(null);
    const onForget = async () => {
      try {
        await api().PCloudForget(email.value);
        err.textContent = t("Password tolta: la prossima copia la chiede di nuovo.", "Password removed: the next copy asks for it again.", "Contraseña quitada: la próxima copia la pide de nuevo.");
      } catch (e) {
        err.textContent = String(e).replace(/^Error:\s*/, "");
      }
      err.hidden = false;
    };

    $("pc-ok").addEventListener("click", onOk);
    $("pc-cancel").addEventListener("click", onCancel);
    $("pc-forget").addEventListener("click", onForget);
    overlay.hidden = false;
    email.focus();
  });
}

// ---- rendering --------------------------------------------------------------

function isBusy() { return state.windowBusy || state.jobsBusy; }

function render() {
  renderChips();
  renderProfiles();
  $("btn-remove").disabled = state.selection.size === 0;
  $("btn-verify").disabled = isBusy();
  const st = $("status-text");
  st.textContent = isBusy() ? t("Copia in corso…", "Copy running…", "Copia en curso…") : t("Pronto", "Ready", "Listo");
  st.classList.toggle("busy", isBusy());
  // A check of a folder (or a copy run inside this window) has no card to stop it from: Abort is here.
  $("btn-stop-window").hidden = !state.windowBusy;
  for (const b of $("sort-toggle").querySelectorAll("button")) {
    b.classList.toggle("active", b.dataset.mode === state.sortMode);
  }
}

function chip(label, count, title, extraClass, runFn) {
  const el = document.createElement("span");
  el.className = "chip" + (extraClass ? " " + extraClass : "");
  el.innerHTML = `${escapeHtml(label)} <span class="count">${count}</span>`;
  const play = document.createElement("button");
  play.title = title;
  play.disabled = isBusy();
  play.innerHTML = `<svg viewBox="0 0 12 12"><path d="M3 1.5l7 4.5-7 4.5z"/></svg>`;
  play.addEventListener("click", async () => {
    // No openLog here: with detached jobs the output goes to the job file,
    // and an empty panel that fills only after "Segui" just looks broken.
    try { await runFn(); refreshJobs(); } catch (e) { showBanner(String(e), true); }
  });
  el.appendChild(play);
  return el;
}

function renderChips() {
  const box = $("tag-chips");
  box.innerHTML = "";
  for (const tag of tags()) {
    const count = state.profiles.filter((p) => p.tag === tag).length;
    box.appendChild(chip(
      tag, count,
      t(`Avvia i profili del gruppo «${tag}»`, `Start the profiles in group «${tag}»`, `Iniciar los perfiles del grupo «${tag}»`),
      "",
      () => withLogin(() => api().RunTag(tag))
    ));
  }
  const untagged = state.profiles.filter((p) => !p.tag).length;
  if (untagged > 0) {
    box.appendChild(chip(
      t("Senza gruppo", "No group", "Sin grupo"), untagged,
      t("Avvia i profili senza gruppo", "Start the profiles without a group", "Iniciar los perfiles sin grupo"),
      "chip-untagged",
      () => withLogin(() => api().RunUntagged())
    ));
  }
}

// Build the display order. "tag": alphabetical groups (untagged last), names
// alphabetical within each group. "manual": the stored array order as-is.
function renderProfiles() {
  const box = $("profiles");
  const empty = $("empty");
  box.innerHTML = "";
  const query = $("profile-search").value.trim().toLowerCase();
  const visible = state.profiles.filter(p => !query ||
    [p.name, p.tag, ...p.sources, ...p.destinations].some(v => (v || "").toLowerCase().includes(query)));
  empty.hidden = state.profiles.length > 0;
  if (query && !visible.length && state.profiles.length) {
    box.textContent = t("Nessun risultato", "No matches", "Sin resultados");
  }
  if (state.sortMode === "manual") {
    for (const p of visible) box.appendChild(profileCard(p, !query));
    return;
  }

  const groups = new Map();
  for (const p of visible) {
    const key = p.tag || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const tagged = [...groups.keys()].filter((k) => k !== "").sort((a, b) => a.localeCompare(b));
  const order = groups.has("") ? [...tagged, ""] : tagged;

  for (const key of order) {
    const list = groups.get(key).slice().sort((a, b) => a.name.localeCompare(b.name));
    const header = document.createElement("div");
    header.className = "group-header";
    header.innerHTML = `${key ? escapeHtml(key) : t("Senza gruppo", "No group", "Sin grupo")} <span class="g-count">${list.length}</span>`;
    box.appendChild(header);
    for (const p of list) box.appendChild(profileCard(p, false));
  }
}

function profileCard(p, draggable) {
  const card = document.createElement("div");
  card.className = "card" + (state.selection.has(p.id) ? " selected" : "");
  card.dataset.id = p.id;

  if (draggable) {
    card.draggable = true;
    attachDrag(card);
    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.title = t("Trascina per cambiare l'ordine", "Drag to change the order", "Arrastra para cambiar el orden");
    handle.innerHTML = `<svg viewBox="0 0 24 24"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>`;
    card.appendChild(handle);
  }

  const status = state.statuses[p.id] || "";
  const job = state.jobOfProfile ? state.jobOfProfile[p.id] : null;
  const dot = document.createElement("span");
  dot.className = "status-dot " + status;
  dot.title = dotTitle(status, state.jobOfProfile ? state.jobOfProfile[p.id] : null);

  const body = document.createElement("div");
  body.className = "card-body";

  const opts = [];
  if (p.options.checksum) opts.push("-c");
  if (p.options.delete) opts.push("--delete");
  if (p.options.dryRun) opts.push("-n");
  if (p.options.compress) opts.push("-z");
  if (p.options.verbose) opts.push("-v");
  if (p.options.inplace) opts.push("--inplace");
  if (p.options.recreateStructure) opts.push(t("cartella", "folder", "carpeta"));
  const nCustom = (p.options.customExcludes || []).length;
  if (p.options.excludeSystemFiles !== false || nCustom > 0) {
    opts.push(nCustom > 0 ? `--exclude ×${nCustom + (p.options.excludeSystemFiles !== false ? 1 : 0)}` : "--exclude");
  }

  const extraSrc = p.sources.length > 1 ? ` <span class="card-count">+${p.sources.length - 1}</span>` : "";
  const extraDest = p.destinations.length > 1 ? ` <span class="card-count">+${p.destinations.length - 1}</span>` : "";

  body.innerHTML = `
    <div class="card-title">
      <h3>${escapeHtml(p.name)}</h3>
      ${p.tag ? `<span class="card-tag">${escapeHtml(p.tag)}</span>` : ""}
      <span class="card-opts">${opts.map((o) => `<span class="card-opt">${o}</span>`).join("")}</span>
    </div>
    <div class="card-path">&#x202A;${escapeHtml(p.sources[0] || "")}${extraSrc} <span class="arrow">→</span> ${escapeHtml(p.destinations[0] || "")}${extraDest}&#x202C;</div>
  `;

  if (status === "running" && job) {
    const prog = document.createElement("div");
    prog.className = "card-progress";
    prog.innerHTML = progressBar(job);
    body.appendChild(prog);
  }

  const actions = document.createElement("div");
  actions.className = "card-actions";

  const btnEdit = document.createElement("button");
  btnEdit.className = "btn ghost small";
  btnEdit.textContent = t("Modifica", "Edit", "Editar");
  btnEdit.addEventListener("click", (e) => { e.stopPropagation(); openEditor(p); });

  const btnRun = document.createElement("button");
  btnRun.className = "btn primary small";
  btnRun.textContent = t("Avvia", "Start", "Iniciar");
  btnRun.disabled = isBusy();
  btnRun.addEventListener("click", async (e) => {
    e.stopPropagation();
    try { await withLogin(() => api().RunOne(p.id)); refreshJobs(); } catch (err) { showBanner(String(err), true); }
  });

  actions.append(btnEdit);

  // Restore is only meaningful when the reverse copy is unambiguous, which is
  // exactly the one-source/one-destination case (see restorePlan in app.go).
  // On any other profile the button would have to guess where each file came
  // from, so it isn't offered at all rather than offered and refused.
  if (p.sources.length === 1 && p.destinations.length === 1) {
    const btnRestore = document.createElement("button");
    btnRestore.className = "btn ghost small";
    btnRestore.textContent = t("Ripristina", "Restore", "Restaurar");
    btnRestore.title = t("Copia dal backup alla cartella originale", "Copy from the backup to the original folder", "Copia de la copia de seguridad a la carpeta original");
    btnRestore.disabled = isBusy();
    btnRestore.addEventListener("click", (e) => {
      e.stopPropagation();
      onRestore(p);
    });
    actions.append(btnRestore);
  }

  actions.append(btnRun);

  // The log of the last run, straight from the card: it is where anyone looks
  // first after a copy finishes, and having to go through Attività for it was
  // a step too many.
  if (job && !job.alive && job.hasLog) {
    const btnLog = document.createElement("button");
    btnLog.className = "btn ghost small";
    btnLog.textContent = t("Registro", "Log", "Registro");
    btnLog.addEventListener("click", (e) => { e.stopPropagation(); followJob(job.jobId); });
    actions.append(btnLog);
  }

  // Only the profile actually running can be stopped, so the button lives on
  // that row, next to its (disabled) Avvia.
  if (status === "running") {
    const btnAbort = document.createElement("button");
    btnAbort.className = "btn danger small";
    btnAbort.textContent = t("Interrompi", "Stop", "Detener");
    btnAbort.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        // A detached job is stopped by signalling its supervisor; Abort only
        // reaches a run happening inside this window.
        if (job && job.alive) await api().StopJob(job.jobId);
        else await api().Abort();
      } catch (err) { showBanner(String(err), true); }
    });
    actions.append(btnAbort);
  }

  card.append(dot, body, actions);

  card.addEventListener("click", () => {
    if (state.selection.has(p.id)) state.selection.delete(p.id);
    else state.selection.add(p.id);
    render();
  });

  return card;
}

// ---- restore -----------------------------------------------------------------

// onRestore runs the copy backwards: from the backup onto the originals. The
// exact paths come from the backend, which knows whether the data sits in the
// destination root or one level down in <dest>/<nome> (ricrea struttura).
async function onRestore(p) {
  let plan;
  try {
    plan = await api().RestorePlanFor(p.id);
  } catch (e) {
    showBanner(String(e), true);
    return;
  }
  if (!plan.allowed) {
    showBanner(plan.reason, true);
    return;
  }

  const answer = await askConfirm({
    title: t("Ripristinare dal backup?", "Restore from the backup?", "¿Restaurar desde la copia de seguridad?"),
    bodyHtml:
      t("I file del backup tornano nella cartella originale e sostituiscono quelli che ci sono.",
        "The backup files go back to the original folder and replace the files there.",
        "Los archivos de la copia vuelven a la carpeta original y sustituyen a los que hay.") +
      `<span class="path">${t("Da", "From", "Desde")}: ${escapeHtml(plan.from)}</span>` +
      `<span class="path">${t("A", "To", "A")}: ${escapeHtml(plan.to)}</span>`,
    confirmLabel: t("Ripristina", "Restore", "Restaurar"),
    checkboxLabel: t("Elimina dall'originale i file che il backup non ha (--delete)",
      "Delete from the original the files the backup does not have (--delete)",
      "Eliminar del original los archivos que la copia no tiene (--delete)"),
  });
  if (!answer) return;

  // --delete going this way is the genuinely destructive combination: it wipes
  // from the user's own folder everything created since the backup was made.
  // One click is not enough consent for that.
  if (answer.checked) {
    const second = await askConfirm({
      title: t("Eliminare durante il ripristino?", "Delete during the restore?", "¿Eliminar durante la restauración?"),
      bodyHtml:
        t(`I file di <strong>${escapeHtml(plan.to)}</strong> che il backup non ha vengono <strong>eliminati</strong>, anche quelli creati dopo l'ultima copia.`,
          `The files in <strong>${escapeHtml(plan.to)}</strong> that the backup does not have are <strong>deleted</strong>, also those made after the last copy.`,
          `Los archivos de <strong>${escapeHtml(plan.to)}</strong> que la copia no tiene se <strong>eliminan</strong>, también los creados tras la última copia.`) +
        `<span class="warn">${t("Se il backup non è aggiornato, perdi dati. Nel dubbio, annulla.",
          "If the backup is not up to date, you lose data. If in doubt, cancel.",
          "Si la copia no está al día, pierdes datos. Si dudas, cancela.")}</span>`,
      confirmLabel: t("Elimina e ripristina", "Delete and restore", "Eliminar y restaurar"),
    });
    if (!second) return;
  }

  try {
    await withLogin(() => api().RunRestore(p.id, answer.checked));
    refreshJobs();
  } catch (e) {
    showBanner(String(e), true);
  }
}

// ---- drag & drop (manual mode only) -----------------------------------------

let dragId = null;

// Un file trascinato da fuori non va aperto dal webview: WebView2 lo apriva in
// una finestra di browser a parte, con il contenuto del file (provato su
// Windows con un trascinamento vero, 08/10/2026). L'app non accetta file
// trascinati: l'unico trascinamento valido è il riordino dei profili, che ha
// dragId. Tutto il resto si ferma qui, con il cursore "non consentito".
for (const type of ["dragover", "drop"]) {
  window.addEventListener(type, (e) => {
    if (dragId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  });
}

function attachDrag(card) {
  card.addEventListener("dragstart", (e) => {
    dragId = card.dataset.id;
    card.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    // Senza dati WebKitGTK (Linux) emette dragstart e poi abbandona il
    // trascinamento: niente dragover né drop, il riordino non avveniva
    // (provato in una pagina minima, 08/10/2026). macOS e Windows partono
    // anche senza.
    e.dataTransfer.setData("text/plain", card.dataset.id);
  });
  card.addEventListener("dragend", () => {
    dragId = null;
    card.classList.remove("dragging");
    for (const c of $("profiles").querySelectorAll(".card")) {
      c.classList.remove("drop-before", "drop-after");
    }
  });
  card.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (!dragId || card.dataset.id === dragId) return;
    const rect = card.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    card.classList.toggle("drop-before", !after);
    card.classList.toggle("drop-after", after);
  });
  card.addEventListener("dragleave", () => {
    card.classList.remove("drop-before", "drop-after");
  });
  card.addEventListener("drop", async (e) => {
    e.preventDefault();
    const targetId = card.dataset.id;
    if (!dragId || targetId === dragId) return;
    const rect = card.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    reorder(dragId, targetId, after);
  });
}

async function reorder(sourceId, targetId, after) {
  const arr = state.profiles.slice();
  const from = arr.findIndex((p) => p.id === sourceId);
  if (from === -1) return;
  const [moved] = arr.splice(from, 1);
  let to = arr.findIndex((p) => p.id === targetId);
  if (to === -1) return;
  if (after) to += 1;
  arr.splice(to, 0, moved);
  state.profiles = arr;
  render();
  try {
    setProfiles(await api().ReorderProfiles(arr.map((p) => p.id)));
    render();
  } catch (e) {
    showBanner(String(e), true);
  }
}

// ---- editor modal ------------------------------------------------------------

function pathRow(listEl, value, browseTitle) {
  const row = document.createElement("div");
  row.className = "path-row";

  const input = document.createElement("input");
  input.type = "text";
  input.value = value || "";
  input.placeholder = t("/percorso", "/path", "/ruta");

  const browse = document.createElement("button");
  browse.className = "btn ghost small";
  browse.textContent = t("Sfoglia…", "Browse…", "Examinar…");
  browse.addEventListener("click", async (e) => {
    e.preventDefault();
    const dir = await api().ChooseDirectory(browseTitle);
    if (!dir) return;
    input.value = dir;
    // Setting .value from script fires no event, and the "ricrea struttura"
    // example quotes these paths — tell the listeners explicitly.
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const remove = document.createElement("button");
  remove.className = "btn ghost small remove-path";
  remove.textContent = "×";
  remove.title = t("Togli questo percorso", "Remove this path", "Quitar esta ruta");
  remove.addEventListener("click", (e) => {
    e.preventDefault();
    if (listEl.children.length > 1) row.remove();
    else input.value = "";
  });

  row.append(input, browse, remove);
  listEl.appendChild(row);
}

function listValues(listEl) {
  return [...listEl.querySelectorAll("input")]
    .map((i) => i.value.trim())
    .filter((v) => v !== "");
}

// ---- ricrea struttura --------------------------------------------------------

let recreateWasOnAtOpen = false;

// lastSegment mirrors pathBase in app.go: the folder name rsync would recreate.
function lastSegment(path) {
  const s = String(path).replace(/\/+$/, "");
  const slash = s.lastIndexOf("/");
  if (slash >= 0) return s.slice(slash + 1);
  const colon = s.lastIndexOf(":");
  return colon >= 0 ? s.slice(colon + 1) : s;
}

// syncRecreateRow repaints the row (grey/red) and shows, with the profile's own
// paths, where the files will actually land. The abstract description of the
// option is easy to misread; the concrete example is not.
function syncRecreateRow() {
  const on = $("f-recreate").checked;
  $("recreate-row").classList.toggle("on", on);

  const src = listValues($("src-list"))[0] || "";
  const dest = listValues($("dest-list"))[0] || "";
  const example = $("recreate-example");

  if (!src || !dest) {
    example.textContent = on
      ? t("la cartella va dentro la destinazione", "the folder goes inside the destination", "la carpeta va dentro del destino")
      : t("il contenuto va direttamente nella destinazione", "the content goes straight into the destination", "el contenido va directamente al destino");
    return;
  }

  const name = lastSegment(src) || t("cartella", "folder", "carpeta");
  const cleanDest = dest.replace(/\/+$/, "");
  example.textContent = on
    ? `${name} → ${cleanDest}/${name}/…`
    : `${name}/… → ${cleanDest}/…`;
}

// confirmRecreateOff explains what switching the option back off does to a
// profile that has already run with it on. With --delete the previously copied
// <dest>/<nome> becomes "extra" for rsync and gets removed — a backup deleted
// by a checkbox. Without --delete nothing is deleted, but the destination ends
// up holding both layouts, which is its own mess.
async function confirmRecreateOff() {
  const src = listValues($("src-list"))[0] || "";
  const dest = listValues($("dest-list"))[0] || "";
  const name = lastSegment(src) || t("cartella", "folder", "carpeta");
  const cleanDest = (dest || t("destinazione", "destination", "destino")).replace(/\/+$/, "");
  const withDelete = $("f-delete").checked;

  const consequence = withDelete
    ? `<span class="warn">${t(
        `Con <strong>--delete</strong> la prossima copia <strong>elimina</strong> ${escapeHtml(cleanDest)}/${escapeHtml(name)}: perdi il backup che c'è.`,
        `With <strong>--delete</strong> the next copy <strong>deletes</strong> ${escapeHtml(cleanDest)}/${escapeHtml(name)}: you lose the backup there.`,
        `Con <strong>--delete</strong> la próxima copia <strong>elimina</strong> ${escapeHtml(cleanDest)}/${escapeHtml(name)}: pierdes la copia que hay.`)}</span>`
    : `<span class="warn">${t(
        `La prossima copia scrive in <strong>${escapeHtml(cleanDest)}</strong> e lascia anche <strong>${escapeHtml(name)}</strong>: avrai due copie.`,
        `The next copy writes into <strong>${escapeHtml(cleanDest)}</strong> and also keeps <strong>${escapeHtml(name)}</strong>: you get two copies.`,
        `La próxima copia escribe en <strong>${escapeHtml(cleanDest)}</strong> y deja también <strong>${escapeHtml(name)}</strong>: tendrás dos copias.`)}</span>`;

  const answer = await askConfirm({
    title: t("Spegnere «Ricrea la cartella»?", "Turn off «Recreate the folder»?", "¿Desactivar «Recrear la carpeta»?"),
    bodyHtml:
      t("I file andranno in un altro punto della destinazione.", "The files will go to a different place in the destination.", "Los archivos irán a otro lugar del destino.") +
      consequence,
    confirmLabel: t("Spegni", "Turn off", "Desactivar"),
  });
  return answer !== null;
}

function openEditor(profile) {
  state.editingId = profile ? profile.id : null;
  $("modal-title").textContent = profile ? t("Modifica il profilo", "Edit profile", "Editar perfil") : t("Nuovo profilo", "New profile", "Nuevo perfil");
  $("f-name").value = profile?.name || "";
  $("f-tag").value = profile?.tag || "";
  $("f-checksum").checked = !!profile?.options.checksum;
  $("f-delete").checked = !!profile?.options.delete;
  $("f-dryrun").checked = !!profile?.options.dryRun;
  $("f-compress").checked = !!profile?.options.compress;
  $("f-verbose").checked = !!profile?.options.verbose;
  $("f-inplace").checked = !!profile?.options.inplace;
  $("f-recreate").checked = !!profile?.options.recreateStructure;
  // Remembered so the warning only fires when switching off something that has
  // already been used for real copies, not on a brand new profile.
  recreateWasOnAtOpen = !!profile?.options.recreateStructure;
  // On for new profiles, and for old ones saved before the option existed
  // (the backend defaults the missing key to true as well).
  $("f-sysexcl").checked = profile ? profile.options.excludeSystemFiles !== false : true;
  $("f-excludes").value = (profile?.options.customExcludes || []).join(", ");

  const srcList = $("src-list");
  const destList = $("dest-list");
  srcList.innerHTML = "";
  destList.innerHTML = "";
  for (const s of (profile?.sources?.length ? profile.sources : [""])) {
    pathRow(srcList, s, t("Scegli la cartella da copiare", "Choose the folder to copy", "Elige la carpeta que copiar"));
  }
  for (const d of (profile?.destinations?.length ? profile.destinations : [""])) {
    pathRow(destList, d, t("Scegli la destinazione", "Choose the destination", "Elige el destino"));
  }

  $("tag-suggestions").hidden = true;

  // After the path rows exist: the example quotes them, and reading them any
  // earlier would only ever find the lists empty.
  syncRecreateRow();

  $("modal").hidden = false;
  $("f-name").focus();
}

// Native <datalist> only suggests while typing in the macOS webview, so the
// tag field gets a real dropdown: clicking it lists every existing tag.
function setupTagAutocomplete() {
  const input = $("f-tag");
  const box = $("tag-suggestions");

  const showSuggestions = () => {
    const query = input.value.trim().toLowerCase();
    const matches = tags().filter((t) => t.toLowerCase().includes(query));
    box.innerHTML = "";

    if (matches.length === 0) {
      box.hidden = true;
      return;
    }

    for (const tag of matches) {
      const count = state.profiles.filter((p) => p.tag === tag).length;
      const item = document.createElement("button");
      item.type = "button";
      item.innerHTML = `<span class="dot"></span><span>${escapeHtml(tag)}</span><span class="count">${count}</span>`;
      // mousedown fires before the input's blur, so the pick isn't lost when
      // the field loses focus
      item.addEventListener("mousedown", (e) => {
        e.preventDefault();
        input.value = tag;
        box.hidden = true;
      });
      box.appendChild(item);
    }
    box.hidden = false;
  };

  input.addEventListener("focus", showSuggestions);
  input.addEventListener("click", showSuggestions);
  input.addEventListener("input", showSuggestions);
  input.addEventListener("blur", () => { box.hidden = true; });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !box.hidden) {
      // close only the dropdown; the modal's Escape handler must not fire
      e.stopPropagation();
      box.hidden = true;
    }
  });
}

function closeEditor() {
  $("modal").hidden = true;
  state.editingId = null;
}

async function saveEditor() {
  const profile = {
    id: state.editingId || "",
    name: $("f-name").value,
    sources: listValues($("src-list")),
    destinations: listValues($("dest-list")),
    tag: $("f-tag").value,
    options: {
      checksum: $("f-checksum").checked,
      delete: $("f-delete").checked,
      dryRun: $("f-dryrun").checked,
      compress: $("f-compress").checked,
      verbose: $("f-verbose").checked,
      inplace: $("f-inplace").checked,
      recreateStructure: $("f-recreate").checked,
      excludeSystemFiles: $("f-sysexcl").checked,
      customExcludes: $("f-excludes").value.split(",").map((s) => s.trim()).filter(Boolean),
    },
  };
  try {
    setProfiles(await api().SaveProfile(profile));
    closeEditor();
    render();
  } catch (e) {
    showBanner(String(e), true);
  }
}

// ---- log side panel ----------------------------------------------------------

// The panel lives to the right of the main content; showing it widens the
// native window (Go side) so it grows outward instead of covering the UI.
async function openLog() {
  if (state.logOpen) return;
  state.logOpen = true;
  $("log-panel").hidden = false;
  try { await api().SetLogVisible(true); } catch (_) {}
}

async function closeLog() {
  if (!state.logOpen) return;
  state.logOpen = false;
  $("log-panel").hidden = true;
  try { await api().SetLogVisible(false); } catch (_) {}
}

function toggleLog() { state.logOpen ? closeLog() : openLog(); }

// ---- log ---------------------------------------------------------------------
//
// A large transfer with -v produces thousands of lines per second. The naive
// version of this (body.textContent += text, then read scrollHeight) was
// measured at ~1700x slower than batching: appending to textContent re-reads
// and rebuilds the whole buffer every time, so the cost grows with the size of
// the log, and reading scrollHeight forces a synchronous layout on each line.
// Together they froze the window for the length of the copy.
//
// Now text is accumulated and written to the DOM once per animation frame, so
// the cost is bounded by the frame rate instead of by rsync's output rate.

const LOG_MAX_CHARS = 400_000; // roughly 5000 lines kept on screen
const LOG_KEEP_CHARS = 300_000; // how much survives a trim
const SCROLL_STICK_PX = 40; // "close enough to the bottom" to keep following

let logPending = "";
let logFrame = null;
let logChars = 0;

function appendLog(text) {
  logPending += text;
  if (logFrame === null) logFrame = requestAnimationFrame(flushLogToDom);
}

function flushLogToDom() {
  logFrame = null;
  if (logPending === "") return;

  const body = $("log-body");
  // Only follow the output if the user is already at the bottom: yanking the
  // view down while they are reading further up is worse than not scrolling.
  const stick = body.scrollHeight - body.scrollTop - body.clientHeight < SCROLL_STICK_PX;

  // A text node is appended, never re-read: what is already on screen is left
  // untouched, which is what keeps this O(new text) instead of O(whole log).
  body.appendChild(document.createTextNode(logPending));
  logChars += logPending.length;
  logPending = "";

  if (logChars > LOG_MAX_CHARS) trimLog(body);
  if (stick) body.scrollTop = body.scrollHeight;
}

// trimLog drops the oldest output once the log gets long. Without a cap a
// multi-hundred-thousand-line transfer would keep growing the DOM until the
// window bogs down for a different reason than the one just fixed.
function trimLog(body) {
  const kept = body.textContent.slice(-LOG_KEEP_CHARS);
  body.textContent = t("⋯ righe precedenti tolte ⋯\n", "⋯ earlier lines removed ⋯\n", "⋯ líneas anteriores quitadas ⋯\n") + kept;
  logChars = body.textContent.length;
}

function clearLog() {
  logPending = "";
  logChars = 0;
  if (logFrame !== null) {
    cancelAnimationFrame(logFrame);
    logFrame = null;
  }
  $("log-body").textContent = "";
}


// ---- attività: job staccati ---------------------------------------------------
//
// Da questa versione una copia non appartiene più alla finestra che l'ha
// avviata: prosegue a finestra chiusa e va ritrovata alla riapertura. Tutto
// qui dentro parte quindi dal disco, non da uno stato tenuto in memoria.

// Polling is only frequent when there is something to watch. Asking the
// backend once a second while nothing is running costs a directory scan and a
// lock check per job, for no news.
const JOBS_POLL_ACTIVE_MS = 1000;
const JOBS_POLL_IDLE_MS = 5000;

let jobsTimer = null;
let followedJob = null;    // jobId di cui stiamo mostrando il log
let followedOffset = 0;    // quanto ne abbiamo già letto
let followedSkipping = false; // già avvisato che stiamo saltando

// deriveProfileStatuses rebuilds the per-profile state shown on the cards.
//
// Until 2.2 this came from run:status events emitted while the runner worked
// inside this window. With detached jobs there is nothing to emit — the copy
// may well have been started by a window that no longer exists — so the state
// is read back from the jobs on disk. The most recent job that mentions a
// profile is the one that describes it, which is also why a status now
// survives closing and reopening the app.
function deriveProfileStatuses() {
  const statuses = {};
  const jobOf = {};
  // state.jobs is newest first, so the first mention of a profile wins.
  for (const j of state.jobs) {
    for (const pid of j.profileIds || []) {
      if (statuses[pid] !== undefined) continue;
      statuses[pid] = j.alive ? "running" : j.status;
      jobOf[pid] = j;
    }
  }
  // Event statuses (detach off) fill the gaps the jobs on disk do not cover;
  // they must not be clobbered by the poll, which knows nothing about them.
  for (const [id, st] of Object.entries(state.eventStatuses)) {
    if (statuses[id] === undefined) statuses[id] = st;
  }
  state.statuses = statuses;
  state.jobOfProfile = jobOf;
  // Avvia must be disabled while anything is running, as it always was: with
  // one job at a time, a live job means the app is busy.
  const busy = state.jobs.some((j) => j.alive);
  if (busy !== state.jobsBusy) {
    state.jobsBusy = busy;
    render();
  } else {
    renderProfileDots();
    renderProfileProgress();
  }
}

// renderProfileDots repaints just the dots, so the poll does not rebuild the
// whole list once a second and lose scroll position or selection.
function renderProfileDots() {
  for (const card of $("profiles").querySelectorAll(".card")) {
    const id = card.dataset.id;
    const dot = card.querySelector(".status-dot");
    if (!dot) continue;
    const st = state.statuses[id] || "";
    dot.className = "status-dot " + st;
    dot.title = dotTitle(st, state.jobOfProfile ? state.jobOfProfile[id] : null);
  }
}

// renderProfileProgress refreshes just the bars, so the poll does not rebuild
// the whole list once a second.
function renderProfileProgress() {
  for (const card of $("profiles").querySelectorAll(".card")) {
    const holder = card.querySelector(".card-progress");
    if (!holder) continue;
    const job = state.jobOfProfile ? state.jobOfProfile[card.dataset.id] : null;
    if (job) updateProgress(holder, job);
  }
}

// Keep the same element so a poll cannot restart the indeterminate animation.
function updateProgress(holder, job) {
  const bar = holder.querySelector(".progress");
  bar.classList.toggle("indeterminate", job.percent < 0);
  bar.firstElementChild.style.width = job.percent >= 0 ? job.percent + "%" : "";
  holder.querySelector(".progress-label").textContent = progressLabel(job);
}

// issuesOf: the first lines of why a copy failed or finished with warnings (the log has the rest).
function issuesOf(job, max) {
  return job && Array.isArray(job.issues) ? job.issues.slice(0, max) : [];
}

function dotTitle(status, job) {
  const summary = job && job.summary ? job.summary : "";
  // The summary already tells the whole story for an interrupted job; adding a
  // label in front of it would just say the same thing twice.
  if (status === "orphaned") return summary || t("Interrotta in modo anomalo: esito non noto", "Stopped abnormally: result unknown", "Detenida de forma anómala: resultado desconocido");

  const why = issuesOf(job, 3);
  const extra = (summary ? " — " + summary : "") + (why.length && status !== "running" ? "\n" + why.join("\n") : "");
  switch (status) {
    case "running": return t("Copia in corso", "Copy running", "Copia en curso") + extra;
    case "success": return t("Ultima copia completata", "Last copy done", "Última copia completada") + extra;
    case "partial": return t("Completata con avvisi: vedi il registro", "Done with warnings: see the log", "Completada con avisos: mira el registro") + extra;
    case "failed":  return t("Fallita: vedi il registro", "Failed: see the log", "Fallida: mira el registro") + extra;
    case "aborted": return t("Interrotta", "Stopped", "Detenida") + extra;
    default:        return "";
  }
}


// progressBar renders the bar. A percentage below zero means rsync has not
// said anything usable yet — an incremental run with nothing to copy never
// reports at all — so the bar shuttles instead of claiming to be at zero.
function progressLabel(job) {
  const known = job.percent >= 0;
  const files = job.filesTotal > 0 ? `${job.filesDone}/${job.filesTotal} ${t("file", "files", "archivos")}` : "";
  const label = known ? `${job.percent}%` : t("in corso", "running", "en curso");
  return label + (files ? " · " + files : "");
}

function progressBar(job) {
  const known = job.percent >= 0;
  return `<span class="progress${known ? "" : " indeterminate"}">
      <span class="progress-fill" style="${known ? `width:${job.percent}%` : ""}"></span>
    </span>
    <span class="progress-label">${escapeHtml(progressLabel(job))}</span>`;
}

function jobStatusLabel(j) {
  if (j.alive) return t("in corso", "running", "en curso");
  switch (j.status) {
    case "success":  return t("completata", "done", "completada");
    case "partial":  return t("completata con avvisi", "done with warnings", "completada con avisos");
    case "failed":   return t("fallita", "failed", "fallida");
    case "aborted":  return t("interrotta", "stopped", "detenida");
    case "orphaned": return t("interrotta in modo anomalo", "stopped abnormally", "detenida de forma anómala");
    default:         return j.status;
  }
}

function shortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(state.lang);
}

async function refreshJobs() {
  let list;
  try { list = await api().ListJobs(); } catch (_) { return; }
  state.jobs = list || [];
  deriveProfileStatuses();

  const live = state.jobs.filter((j) => j.alive);
  const badge = $("jobs-badge");
  badge.hidden = live.length === 0;
  badge.textContent = String(live.length);

  renderRunningNote(live);
  if (!$("jobs-modal").hidden) renderJobsList();
  if (followedJob) pullFollowedLog();
}

// A job left running by a previous session is the whole point of the feature,
// so the window says so instead of looking idle while a copy is under way.
function renderRunningNote(live) {
  const note = $("running-note");
  const orphans = state.jobs.filter((j) => j.status === "orphaned");

  const single = live.length === 1;
  const orphan = !live.length && orphans.length > 0;
  if (live.length || orphan) {
    note.classList.toggle("orphan", orphan);
    if (!note.firstElementChild || single !== !!note.querySelector(".progress")) {
      note.innerHTML = '<span class="pulse"></span><span></span>' + (single ? progressBar(live[0]) : "");
    }
    const label = note.children[1];
    if (single) {
      const job = live[0];
      const name = document.createElement("strong");
      name.textContent = job.label;
      label.replaceChildren(name, job.currentProfile ? " — " + job.currentProfile : "");
      updateProgress(note, job);
    } else if (orphan) {
      label.textContent = orphans.length === 1
        ? t("Una copia si è interrotta in modo anomalo: esito non noto.", "A copy stopped abnormally: result unknown.", "Una copia se detuvo de forma anómala: resultado desconocido.")
        : t(`${orphans.length} copie si sono interrotte in modo anomalo.`, `${orphans.length} copies stopped abnormally.`, `${orphans.length} copias se detuvieron de forma anómala.`);
    } else {
      label.textContent = t(`${live.length} copie in corso`, `${live.length} copies running`, `${live.length} copias en curso`);
    }
    note.hidden = false;
    return;
  }
  note.hidden = true;
}

function renderJobsList() {
  const box = $("jobs-list");
  if (state.jobs.length === 0) {
    box.innerHTML = `<div class="jobs-empty">${t("Nessuna copia recente.", "No recent copies.", "Ninguna copia reciente.")}</div>`;
    return;
  }

  // Keep the controls mounted during polling, including between mouse down and up.
  box.querySelector(".jobs-empty")?.remove();
  const previous = new Map(Array.from(box.children, row => [row.dataset.jobId, row]));
  let index = 0;
  for (const j of state.jobs) {
    const row = previous.get(j.jobId) || document.createElement("div");
    previous.delete(j.jobId);
    row.dataset.jobId = j.jobId;
    row.className = "job-row";

    const dot = document.createElement("span");
    dot.className = "job-dot " + (j.alive ? "running" : j.status);

    const main = document.createElement("div");
    main.className = "job-main";
    const where = j.alive && j.currentProfile ? ` — ${j.currentProfile}` : "";
    main.innerHTML = `
      <span class="job-name">${escapeHtml(j.label)}${escapeHtml(where)}</span>
      <span class="job-meta">${escapeHtml(jobStatusLabel(j))} · ${escapeHtml(shortTime(j.startedAt))}${
        j.summary ? " · " + escapeHtml(j.summary) : ""}</span>`;

    if (!j.alive) {
      for (const line of issuesOf(j, 2)) {
        const w = document.createElement("span");
        w.className = "job-issues";
        w.textContent = line;
        w.title = line;
        main.appendChild(w);
      }
    }

    if (j.alive) {
      const existing = row.querySelector(".job-progress");
      if (existing) updateProgress(existing, j);
      const prog = existing ? existing.cloneNode(true) : document.createElement("div");
      prog.className = "job-progress";
      if (!existing) prog.innerHTML = progressBar(j);
      main.appendChild(prog);
    }

    const actions = document.createElement("div");
    actions.className = "job-actions";

    // "Segui" and not "Riprendi": this reattaches to a copy already under way.
    // Restarting an interrupted one is what Avvia already does — rsync is
    // incremental, so running it again resumes by its nature.
    if (j.alive || j.hasLog) {
      const follow = document.createElement("button");
      follow.className = "btn ghost small";
      follow.textContent = j.alive ? t("Segui", "Follow", "Seguir") : t("Registro", "Log", "Registro");
      follow.addEventListener("click", () => followJob(j.jobId));
      actions.append(follow);
    }
    if (j.alive) {
      const stop = document.createElement("button");
      stop.className = "btn danger small";
      stop.textContent = t("Interrompi", "Stop", "Detener");
      stop.addEventListener("click", async () => {
        try { await api().StopJob(j.jobId); } catch (e) { showBanner(String(e), true); }
      });
      actions.append(stop);
    }

    for (const part of [dot, main, actions]) {
      const current = row.querySelector("." + part.classList[0]);
      if (!current) row.append(part);
      else if (!current.isEqualNode(part)) current.replaceWith(part);
    }
    if (box.children[index] !== row) box.insertBefore(row, box.children[index] || null);
    index++;
  }
  for (const obsolete of previous.values()) {
    obsolete.remove();
  }
}

// followJob shows a job's log in the side panel, reading it from disk in
// chunks. Chunks, not lines: a job that ran unattended can have written
// megabytes, and feeding those to the webview one line at a time is exactly
// what froze the window before 2.2.1.
async function followJob(jobId) {
  followedJob = jobId;
  // 0 means "give me the end of it": a job running unattended can have
  // written megabytes, and replaying them would stall the window without
  // showing anything anyone wanted to read.
  followedOffset = 0;
  followedSkipping = false;
  clearLog();
  closeJobsModal();
  openLog();
  await pullFollowedLog();
}

async function pullFollowedLog() {
  if (!followedJob) return;
  try {
    const chunk = await api().ReadJobLog(followedJob, followedOffset);
    if (chunk.missing) {
      if (followedOffset === 0) {
        const j = state.jobs.find((x) => x.jobId === followedJob);
        appendLog((j && j.summary ? j.summary + "\n" : "") +
          t("(registro cancellato: la copia era riuscita)\n", "(log deleted: the copy was successful)\n", "(registro borrado: la copia fue correcta)\n"));
      }
      followedJob = null;
      return;
    }
    // A job writing faster than we read makes every poll a skip; saying so
    // each time would bury the output under its own warning. Once is enough,
    // until we manage to keep up again.
    if (chunk.skipped && !followedSkipping) {
      appendLog(followedOffset === 0
        ? t("⋯ registro lungo: solo le righe finali ⋯\n", "⋯ long log: only the last lines ⋯\n", "⋯ registro largo: solo las últimas líneas ⋯\n")
        : t("⋯ righe saltate: il registro è troppo veloce ⋯\n", "⋯ lines skipped: the log is too fast ⋯\n", "⋯ líneas omitidas: el registro va demasiado rápido ⋯\n"));
    }
    followedSkipping = chunk.skipped;
    if (chunk.text) {
      appendLog(chunk.text);
    }
    followedOffset = chunk.offset;
    const j = state.jobs.find((x) => x.jobId === followedJob);
    if (j && !j.alive && !chunk.text) followedJob = null; // finito e letto tutto
  } catch (_) {
    followedJob = null;
  }
}

function openJobsModal() {
  $("jobs-modal").hidden = false;
  renderJobsList();
}

// openRsyncModal shows where to get rsync, hiding the platform rows that make
// no sense where we are.
function openRsyncModal(platform) {
  const isMac = platform === "darwin";
  const isWin = platform === "windows";
  for (const b of document.querySelectorAll("#rsync-modal .mac-only")) b.hidden = !isMac;
  for (const b of document.querySelectorAll("#rsync-modal .win-only")) b.hidden = !isWin;
  $("rsync-modal").hidden = false;
}
function closeJobsModal() { $("jobs-modal").hidden = true; }

function startJobsPolling() {
  if (jobsTimer !== null) return;
  scheduleJobsPoll(0);
}

// A self-rescheduling timeout rather than setInterval: a slow poll must not
// have the next one queued up behind it.
function scheduleJobsPoll(delay) {
  jobsTimer = setTimeout(async () => {
    await refreshJobs();
    const busy = followedJob !== null ||
      state.jobs.some((j) => j.alive) ||
      !$("jobs-modal").hidden;
    scheduleJobsPoll(busy ? JOBS_POLL_ACTIVE_MS : JOBS_POLL_IDLE_MS);
  }, delay);
}

// ---- licenses --------------------------------------------------------------------
// Opened by a click on the version number (on macOS also from the app menu). The texts are inside
// the program: no network. Group titles and descriptions come from Go in Italian; LIC_TESTI maps
// them to the three languages (an unknown string is shown as it is).
const LIC_TESTI = {
  "Il programma": ["The program", "El programa"],
  "Elenchi ragionati dei componenti": ["Annotated lists of components", "Listas comentadas de componentes"],
  "Librerie Go incorporate": ["Built-in Go libraries", "Bibliotecas de Go incorporadas"],
  "Librerie JavaScript incorporate": ["Built-in JavaScript libraries", "Bibliotecas de JavaScript incorporadas"],
  "Altri componenti": ["Other components", "Otros componentes"],
  "La licenza del programma.": ["The license of the program.", "La licencia del programa."],
  "Cosa c'è dentro, con versione, licenza e modifiche.": ["What is inside, with version, license and changes.", "Qué hay dentro, con versión, licencia y cambios."],
  "Componente che accompagna il pacchetto (testo scritto a mano).": ["Component that comes with the package (hand-written text).", "Componente que acompaña al paquete (texto escrito a mano)."],
  "Libreria Go compilata nel programma.": ["Go library compiled into the program.", "Biblioteca de Go compilada en el programa."],
  "Libreria JavaScript compilata nell'interfaccia.": ["JavaScript library compiled into the interface.", "Biblioteca de JavaScript compilada en la interfaz."],
  "vedi il testo": ["see the text", "ver el texto"],
  "elenco ragionato": ["annotated list", "lista comentada"],
  "avviso (NOTICE)": ["notice (NOTICE)", "aviso (NOTICE)"],
  "elenco degli autori": ["list of authors", "lista de autores"],
  "crediti": ["credits", "créditos"],
  "pubblico dominio": ["public domain", "dominio público"],
  "Apache-2.0 con eccezioni LLVM": ["Apache-2.0 with LLVM exceptions", "Apache-2.0 con excepciones de LLVM"],
  "Go (libreria standard e runtime)": ["Go (standard library and runtime)", "Go (biblioteca estándar y runtime)"],
};
const LIC_GO = "Go (libreria standard e runtime)"; // the catalog adds " (PATENTS)" etc. after it
const licT = (s) => {
  const m = LIC_TESTI[s];
  if (m) return state.lang === "en" ? m[0] : state.lang === "es" ? m[1] : s;
  return s.startsWith(LIC_GO) ? licT(LIC_GO) + s.slice(LIC_GO.length) : s;
};
const lic = { aperti: new Set(), catalogo: null };

function drawLicenses() {
  const box = $("lic-elenco");
  box.replaceChildren();
  lic.catalogo.gruppi.forEach((g, i) => {
    const gr = document.createElement("div");
    gr.className = "lic-gruppo";
    const open = lic.aperti.has(i);
    const head = document.createElement("button");
    head.type = "button";
    head.className = "lic-testa";
    head.innerHTML = `<span class="freccia">${open ? "▼" : "▶"}</span><span>${escapeHtml(licT(g.titolo))}</span><span class="conta">${g.voci.length}</span>`;
    head.addEventListener("click", () => {
      if (lic.aperti.has(i)) lic.aperti.delete(i); else lic.aperti.add(i);
      drawLicenses();
    });
    gr.appendChild(head);
    if (open) {
      for (const v of g.voci) {
        const r = document.createElement("div");
        r.className = "lic-riga";
        r.title = licT(v.come || "");
        const nome = document.createElement("span");
        nome.className = "nome";
        nome.textContent = licT(v.nome);
        const tipo = document.createElement("span");
        tipo.className = "tipo";
        tipo.textContent = licT(v.licenza);
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn ghost small";
        b.textContent = t("Leggi", "Read", "Leer");
        b.addEventListener("click", () => readLicense(v));
        r.append(nome, tipo, b);
        gr.appendChild(r);
      }
    }
    box.appendChild(gr);
  });
}

async function readLicense(v) {
  try {
    const testo = await api().TestoLicenza(v.k);
    $("lic-voce").textContent = licT(v.nome) + " · " + licT(v.licenza);
    $("lic-testo").textContent = testo;
    $("lic-elenco").hidden = true; $("lic-nota").hidden = true; $("lic-lettura").hidden = false;
  } catch (e) { showBanner(String(e), true); }
}

function licenseTexts() {
  $("lic-titolo").textContent = "RsyncGUI " + lic.catalogo.versione + " · " + t("Licenze", "Licenses", "Licencias");
  $("lic-nota").textContent = lic.catalogo.raccolta
    ? t("Qui sono i testi di licenza di tutto ciò che sta dentro RsyncGUI. Aprendo un gruppo vedi i componenti; «Leggi» mostra il testo intero. Non serve la rete.",
        "Here are the license texts of everything inside RsyncGUI. Opening a group shows its components; “Read” shows the full text. No network needed.",
        "Aquí están los textos de licencia de todo lo que hay dentro de RsyncGUI. Al abrir un grupo ves los componentes; «Leer» muestra el texto completo. No hace falta red.")
    : t("Questa copia è stata compilata a mano senza la raccolta delle licenze: ne mostra solo una parte.",
        "This copy was built by hand without the license collection: it shows only a part.",
        "Esta copia se compiló a mano sin la recopilación de licencias: muestra solo una parte.");
}

async function openLicenses() {
  try {
    lic.catalogo = await api().Licenze();
  } catch (e) { showBanner(String(e), true); return; }
  licenseTexts();
  $("lic-nota").hidden = false; $("lic-elenco").hidden = false; $("lic-lettura").hidden = true;
  drawLicenses();
  $("lic-modal").hidden = false;
}

// Same window, new language: texts again, without resetting the groups the user opened.
function openLicensesRepaint() {
  licenseTexts();
  drawLicenses();
}

function closeLicenses() { $("lic-modal").hidden = true; }

function backFromLicenseText() {
  $("lic-lettura").hidden = true; $("lic-elenco").hidden = false; $("lic-nota").hidden = false;
}

// ---- wiring -------------------------------------------------------------------

// setLanguage repaints every text: the fixed ones and the lists drawn by script.
async function setLanguage(lang) {
  state.lang = LINGUE.includes(lang) ? lang : "it";
  applyStaticTexts();
  render();
  if (!$("jobs-modal").hidden) renderJobsList();
  if (!$("lic-modal").hidden && lic.catalogo) openLicensesRepaint();
  renderRunningNote(state.jobs.filter((j) => j.alive));
  try { await api().SetLanguage(state.lang); } catch (e) { showBanner(String(e), true); }
  showIntegrity(); // after SetLanguage: the backend writes it in the new language
}

function wire() {
  setupTagAutocomplete();
  $("btn-lang").addEventListener("click", () => {
    setLanguage(LINGUE[(LINGUE.indexOf(state.lang) + 1) % LINGUE.length]);
  });
  $("btn-add").addEventListener("click", () => openEditor(null));

  $("btn-stop-window").addEventListener("click", async () => {
    try { await api().Abort(); } catch (e) { showBanner(String(e), true); }
  });

  $("btn-remove").addEventListener("click", async () => {
    if (state.selection.size === 0) return;
    // The names, not "are you sure": a click on a card selects it, and profiles.json is what once got lost.
    const names = state.profiles.filter((p) => state.selection.has(p.id)).map((p) => p.name);
    const shown = names.slice(0, 8).map((n) => `<li>${escapeHtml(n)}</li>`).join("") + (names.length > 8 ? `<li>… +${names.length - 8}</li>` : "");
    const answer = await askConfirm({
      title: t(`Rimuovere ${names.length === 1 ? "questo profilo" : names.length + " profili"}?`,
        `Remove ${names.length === 1 ? "this profile" : names.length + " profiles"}?`,
        `¿Quitar ${names.length === 1 ? "este perfil" : names.length + " perfiles"}?`),
      bodyHtml: `<ul>${shown}</ul>` + t("Le cartelle e i file non si toccano: sparisce solo il profilo dall'elenco.",
        "Folders and files are not touched: only the profile disappears from the list.",
        "Las carpetas y los archivos no se tocan: solo el perfil desaparece de la lista."),
      confirmLabel: t("Rimuovi", "Remove", "Quitar"),
    });
    if (answer === null) return;
    try {
      setProfiles(await api().DeleteProfiles([...state.selection]));
      state.selection.clear();
      render();
    } catch (e) { showBanner(String(e), true); }
  });

  $("sort-toggle").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    state.sortMode = btn.dataset.mode;
    localStorage.setItem("sortMode", state.sortMode);
    render();
  });

  // The checkbox has already flipped by the time "change" fires, so a refused
  // confirmation puts it back on.
  $("f-recreate").addEventListener("change", async (e) => {
    if (!e.target.checked && recreateWasOnAtOpen) {
      if (!(await confirmRecreateOff())) {
        e.target.checked = true;
      }
    }
    syncRecreateRow();
  });
  // The live example quotes the paths, so it has to follow them as they change.
  $("f-delete").addEventListener("change", syncRecreateRow);
  for (const list of ["src-list", "dest-list"]) {
    $(list).addEventListener("input", syncRecreateRow);
  }

  $("btn-jobs").addEventListener("click", openJobsModal);

  $("btn-clear-history").addEventListener("click", async () => {
    try {
      const n = await api().ClearJobHistory();
      state.eventStatuses = {};
      await refreshJobs();
      render();
      showBanner(n > 0 ? t(`Tolte ${n} copie dalla cronologia.`, `${n} copies removed from the history.`, `${n} copias quitadas del historial.`) : t("Nessuna copia da togliere.", "No copies to remove.", "Ninguna copia que quitar."), false);
    } catch (e) { showBanner(String(e), true); }
  });
  $("f-retention").addEventListener("change", async (e) => {
    const hours = Math.max(1, Math.min(720, parseInt(e.target.value, 10) || 8));
    e.target.value = hours;
    try { await api().SetHistoryRetention(hours); }
    catch (err) { showBanner(String(err), true); }
  });
  $("btn-rsync-info").addEventListener("click", () => openRsyncModal(state.platform));
  $("rsync-close").addEventListener("click", () => { $("rsync-modal").hidden = true; });
  $("rsync-modal").addEventListener("click", (e) => {
    if (e.target === $("rsync-modal")) $("rsync-modal").hidden = true;
  });
  for (const b of document.querySelectorAll("#rsync-modal [data-site]")) {
    b.addEventListener("click", () => {
      api().OpenRsyncSite(b.dataset.site).catch((e) => showBanner(String(e), true));
    });
  }
  $("jobs-close").addEventListener("click", closeJobsModal);
  $("jobs-modal").addEventListener("click", (e) => {
    if (e.target === $("jobs-modal")) closeJobsModal();
  });
  $("f-detach").addEventListener("change", async (e) => {
    try { await api().SetDetachJobs(e.target.checked); }
    catch (err) { showBanner(String(err), true); }
  });

  $("versione").addEventListener("click", openLicenses);
  $("lic-indietro").addEventListener("click", backFromLicenseText);
  $("lic-chiudi").addEventListener("click", closeLicenses);
  $("lic-modal").addEventListener("click", (e) => { if (e.target === $("lic-modal")) closeLicenses(); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || $("lic-modal").hidden) return;
    if (!$("lic-lettura").hidden) backFromLicenseText(); else closeLicenses();
  });
  $("btn-cancel").addEventListener("click", closeEditor);
  $("btn-save").addEventListener("click", saveEditor);
  $("modal").addEventListener("click", (e) => { if (e.target === $("modal")) closeEditor(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("modal").hidden) closeEditor();
  });

  $("btn-add-src").addEventListener("click", (e) => {
    e.preventDefault();
    pathRow($("src-list"), "", t("Scegli la cartella da copiare", "Choose the folder to copy", "Elige la carpeta que copiar"));
  });
  $("btn-add-dest").addEventListener("click", (e) => {
    e.preventDefault();
    pathRow($("dest-list"), "", t("Scegli la destinazione", "Choose the destination", "Elige el destino"));
  });
  $("btn-add-pcloud").addEventListener("click", async (e) => {
    e.preventDefault();
    const spec = await askPCloudFolder();
    if (spec) pathRow($("dest-list"), spec, t("Scegli la destinazione", "Choose the destination", "Elige el destino"));
  });

  $("profile-search").addEventListener("input", () => {
    state.selection.clear();
    render();
  });
  $("btn-log").addEventListener("click", toggleLog);
  $("btn-close-log").addEventListener("click", closeLog);
  $("btn-clear-log").addEventListener("click", clearLog);

  $("btn-verify").addEventListener("click", async () => {
    const dir = await api().ChooseDirectory(t("Scegli la cartella da controllare", "Choose the folder to check", "Elige la carpeta que comprobar"));
    if (!dir) return;
    openLog();
    try { await api().VerifyFolder(dir); } catch (e) { showBanner(String(e), true); }
  });

  $("btn-export").addEventListener("click", async () => {
    try {
      const path = await api().ExportProfiles();
      if (path) showBanner(t("Profili esportati in ", "Profiles exported to ", "Perfiles exportados a ") + path, false);
    } catch (e) { showBanner(String(e), true); }
  });

  $("btn-import").addEventListener("click", async () => {
    try {
      const res = await api().ImportProfiles();
      if (res) {
        const s = await api().GetState();
        setProfiles(s.profiles);
        render();
        const copy = res.asCopy ? t(`, ${res.asCopy} come copia «(importato)»`, `, ${res.asCopy} as a copy “(imported)”`, `, ${res.asCopy} como copia «(importado)»`) : "";
        const same = res.identical ? t(`, ${res.identical} già presenti`, `, ${res.identical} already there`, `, ${res.identical} ya presentes`) : "";
        showBanner(t(`Importati: ${res.added} nuovi${copy}${same}.`,
          `Imported: ${res.added} new${copy}${same}.`,
          `Importados: ${res.added} nuevos${copy}${same}.`), false);
      }
    } catch (e) { showBanner(String(e), true); }
  });

  window.runtime.EventsOn("apri-licenze", openLicenses);
  window.runtime.EventsOn("run:log", appendLog);
  window.runtime.EventsOn("run:busy", (busy) => {
    state.windowBusy = busy;
    render();
  });
  window.runtime.EventsOn("jobs:changed", refreshJobs);
  window.runtime.EventsOn("run:status", (ev) => {
    state.eventStatuses[ev.id] = ev.status;
    render();
  });
}

// The profiles file could not be read at start. The backend kept a copy and refuses to save
// until the user confirms; "Cancel" leaves it that way (nothing is lost, nothing is saved).
async function warnProfilesProblem(message) {
  const answer = await askConfirm({
    title: t("Il file dei profili non si legge", "The profiles file cannot be read", "El archivo de perfiles no se puede leer"),
    bodyHtml: `<p>${escapeHtml(message)}</p>` + t("Se scegli «Riparti da zero» l'elenco resta vuoto e puoi salvare profili nuovi.",
      "If you choose “Start empty” the list stays empty and you can save new profiles.",
      "Si eliges «Empezar de cero» la lista queda vacía y puedes guardar perfiles nuevos."),
    confirmLabel: t("Riparti da zero", "Start empty", "Empezar de cero"),
  });
  if (answer === null) {
    showBanner(t("I profili non si salvano finché non confermi l'avviso (riavvia l'app per vederlo di nuovo).",
      "Profiles are not saved until you confirm the warning (restart the app to see it again).",
      "Los perfiles no se guardan hasta que confirmes el aviso (reinicia la app para verlo otra vez)."), true);
    return;
  }
  try { await api().AcceptProfilesProblem(); } catch (e) { showBanner(String(e), true); }
}

async function init() {
  wire();
  const s = await api().GetState();
  // First start: the system language, if it is one of the three.
  state.lang = LINGUE.includes(s.language) ? s.language : systemLanguage();
  applyStaticTexts();
  if (s.language !== state.lang) api().SetLanguage(state.lang).catch(() => {});
  setProfiles(s.profiles);
  if (s.profilesProblem) await warnProfilesProblem(s.profilesProblem);
  state.windowBusy = s.busy;
  $("f-detach").checked = s.detachJobs !== false;
  $("f-retention").value = s.historyRetentionHours || 8;
  state.platform = piattaforma;
  startJobsPolling();
  // La guida all'installazione serve solo se rsync manca: con rsync trovato
  // il pulsante in Attività confondeva (segnalato dalle prove su Linux e Windows).
  $("btn-rsync-info").hidden = !!s.rsyncPath;
  if (!s.rsyncPath) {
    // Without rsync this app can do nothing at all: a banner is too easy to
    // miss, so the install guide opens by itself.
    showBanner(t("rsync non trovato. Installalo per avviare le copie.", "rsync not found. Install it to start the copies.", "rsync no encontrado. Instálalo para iniciar las copias."), true);
    openRsyncModal(state.platform);
  }
  render();
}

// Integrità del programma (internal/autoverifica): parte dopo il primo disegno
// e non blocca niente. Se i file sono diversi dall'originale compare anche un avviso.
let integrityShown = false; // the banner only once, not at every language change
async function showIntegrity() {
  try {
    const s = await api().VerifyIntegrity();
    const el = $("integrity");
    el.textContent = s.titolo;
    el.title = s.dettaglio || s.titolo;
    el.dataset.esito = s.esito;
    el.hidden = false;
    if (!integrityShown && (s.esito === "diversi" || s.esito === "firma_non_valida")) {
      showBanner(s.titolo + ". " + (s.dettaglio || ""), true);
    }
    integrityShown = true;
  } catch (e) { /* nessuna riga: verifica non disponibile */ }
}

window.addEventListener("DOMContentLoaded", () => { init(); setTimeout(showIntegrity, 600); });
