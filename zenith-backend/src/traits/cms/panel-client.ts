/**
 * The script of the editing panel (panel.ts), as text: it runs in the browser. No templates and no HTML from text:
 * every element is made with `el`, and what comes from the API is only ever text or a checked attribute.
 *
 * RichText is written as Tiptap/ProseMirror JSON. A value the visual editor would not give back exactly as it is
 * (another editor's format, an unknown node) is edited as JSON instead, so opening it never loses anything.
 */
export const PANEL_CLIENT = String.raw`
"use strict";
(() => {
  const root = document.getElementById("app");
  const app = document.documentElement.dataset.app;
  const base = location.pathname.replace(/\/zen\/cms\/panel\/?$/, "");
  const spanish = (navigator.language || "es").toLowerCase().startsWith("es");
  const t = (es, en) => (spanish ? es : en);
  document.documentElement.lang = spanish ? "es" : "en";
  const KEY = "zenith-cms:" + base + ":" + app;
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch (_e) { /* a private window */ }
  const keep = (change) => {
    Object.assign(saved, change);
    try { sessionStorage.setItem(KEY, JSON.stringify(saved)); } catch (_e) { /* a private window */ }
  };
  const state = { me: null, types: [], rows: [], more: false, entry: null, type: null, search: "", status: "" };

  // ── DOM ──
  const el = (tag, props, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "class") node.className = v;
      else if (k === "value") node.value = v;
      else node.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
  };
  let ids = 0;
  const newId = () => "f" + ++ids;
  const button = (text, run, cls, more) => el("button", { type: "button", class: cls, onclick: run, ...more }, text);
  let noticeTimer;
  const say = (text) => {
    document.getElementById("say").textContent = text;
    document.querySelector(".notice")?.remove();
    const n = el("div", { class: "notice", "aria-hidden": "true" }, text);
    document.body.append(n);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => n.remove(), 6000);
  };
  const date = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

  // ── API ──
  class Refused extends Error {
    constructor(status, body) {
      super((body && body.error) || t("El servidor respondió " + status + ".", "The server answered " + status + "."));
      this.status = status;
      this.body = body || {};
    }
  }
  const send = async (method, path, body, more = {}) => {
    const headers = { "Zen-Application-Id": app };
    if (saved.token) headers["Zen-Session-Token"] = saved.token;
    if (saved.tenant && more.tenant !== false) headers["Zen-Tenant-Id"] = saved.tenant;
    const raw = body instanceof Blob;
    if (body !== undefined) headers["Content-Type"] = raw ? body.type || "application/octet-stream" : "application/json";
    let res;
    try {
      res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    } catch (_e) {
      throw new Error(t("Sin conexión con el servidor. Comprueba la red y repite.", "Cannot reach the server. Check the network and try again."));
    }
    const text = await res.text();
    let answer = null;
    try { answer = text ? JSON.parse(text) : null; } catch (_e) { /* not JSON */ }
    if (!res.ok) {
      if (saved.token && !more.signing && (res.status === 401 || (answer && answer.code === 209))) {
        keep({ token: null });
        enter(t("La sesión ha caducado. Entra otra vez.", "Your session has expired. Sign in again."));
      }
      throw new Refused(res.status, answer);
    }
    return answer;
  };
  const E = (id) => "/zen/cms/entries/" + encodeURIComponent(id);
  /** Runs an action of a button: no double clicks, and what goes wrong is said. */
  const doing = (run) => async (event) => {
    const b = event && event.currentTarget;
    if (b && b.disabled) return;
    if (b) b.disabled = true;
    try { await run(event); } catch (e) { say(e.message); } finally { if (b) b.disabled = false; }
  };

  // ── Signing in ──
  const canPasskey = document.documentElement.dataset.passkeys === "on" && typeof PublicKeyCredential === "function" && !!PublicKeyCredential.parseRequestOptionsFromJSON;
  /** Asks the browser for a passkey: { ceremony, response }, or null when the person closes its dialog. */
  const askPasskey = async (path, body) => {
    const { ceremony, options } = await send("POST", path, body, { signing: true, tenant: false });
    const json = options.publicKey || options;
    let got;
    try {
      got = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(json) });
    } catch (e) {
      if (e.name === "NotAllowedError" || e.name === "AbortError") return null;
      throw new Error(t("Este equipo no puede usar esa llave de acceso aquí.", "This device cannot use that passkey here."));
    }
    return { ceremony, response: got.toJSON(), rpId: json.rpId };
  };
  /** The server does not know this passkey: the password manager may stop offering it. */
  const forgetPasskey = async (key) => {
    if (!PublicKeyCredential.signalUnknownCredential || !key.rpId) return;
    try { await PublicKeyCredential.signalUnknownCredential({ rpId: key.rpId, credentialId: key.response.id }); } catch (_e) { /* only a hint */ }
  };
  const enter = (why, mfaToken) => {
    state.me = null;
    state.entry = null;
    dirty = null;
    for (const d of document.querySelectorAll("dialog")) d.remove();
    const problem = el("p", { class: "trouble", role: "alert" }, why || "");
    const name = newId(), pass = newId(), code = newId();
    const codeInput = mfaToken && el("input", { id: code, name: "code", required: true, autocomplete: "one-time-code", inputmode: "text", autocapitalize: "none", spellcheck: "false" });
    const user = !mfaToken && el("input", { id: name, name: "username", required: true, autocomplete: "username", autocapitalize: "none", autocorrect: "off", spellcheck: "false" });
    const word = !mfaToken && el("input", { id: pass, name: "password", type: "password", required: true, autocomplete: "current-password" });
    const show = !mfaToken && button(t("Mostrar", "Show"), () => {
      const on = word.type === "password";
      word.type = on ? "text" : "password";
      show.setAttribute("aria-pressed", String(on));
    }, "plain", { "aria-pressed": "false", "aria-label": t("Mostrar la contraseña", "Show the password") });
    const go = el("button", { class: "main" }, t("Entrar", "Sign in"));
    const submit = async (event) => {
      event.preventDefault();
      go.disabled = true;
      problem.textContent = "";
      try {
        let answer;
        if (mfaToken) {
          const value = codeInput.value.trim();
          answer = await send("POST", "/login/mfa", { mfaToken, [/^\d{6,8}$/.test(value) ? "code" : "recoveryCode"]: value }, { signing: true, tenant: false });
        } else {
          answer = await send("POST", "/login", { username: user.value.trim(), password: word.value }, { signing: true, tenant: false });
        }
        keep({ token: answer.sessionToken });
        await start();
      } catch (e) {
        if (!mfaToken && e.body && e.body.mfaToken) return enter("", e.body.mfaToken);
        problem.textContent = e.message;
        go.disabled = false;
        (codeInput || user).focus();
      }
    };
    const withPasskey = canPasskey && button(t("Usar una llave de acceso", "Use a passkey"), async () => {
      withPasskey.disabled = true;
      problem.textContent = "";
      let key;
      try {
        key = mfaToken ? await askPasskey("/login/mfa/webauthn/options", { mfaToken }) : await askPasskey("/login/passkey/options", {});
        if (key) {
          const proof = { ceremony: key.ceremony, response: key.response };
          const answer = mfaToken
            ? await send("POST", "/login/mfa", { mfaToken, webauthn: proof }, { signing: true, tenant: false })
            : await send("POST", "/login/passkey", proof, { signing: true, tenant: false });
          keep({ token: answer.sessionToken });
          return await start();
        }
      } catch (e) {
        if (key && !mfaToken && e.status === 404) await forgetPasskey(key);
        problem.textContent = e.message;
      }
      withPasskey.disabled = false;
      withPasskey.focus();
    });
    root.replaceChildren(el("main", { class: "enter" },
      el("h1", {}, t("Entra para editar el contenido", "Sign in to edit content")),
      el("form", { method: "post", onsubmit: submit },
        mfaToken
          ? el("div", { class: "field" }, el("label", { for: code }, t("Código de tu app de autenticación o de recuperación", "Code from your authenticator app, or a recovery code")), codeInput)
          : [
            el("div", { class: "field" }, el("label", { for: name }, t("Usuario o correo", "Username or email")), user),
            el("div", { class: "field" }, el("div", { class: "bar" }, el("label", { for: pass }, t("Contraseña", "Password")), show), word),
          ],
        problem,
        el("div", { class: "bar" }, go, withPasskey, mfaToken && button(t("Volver", "Back"), () => enter(), "plain")))));
    (codeInput || user).focus();
  };
  const leave = async () => {
    if (!(await mayLeave())) return;
    try { await send("POST", "/logout", {}, { signing: true, tenant: false }); } catch (_e) { /* already closed */ }
    keep({ token: null, tenant: null });
    history.replaceState(null, "", location.pathname + location.search);
    enter();
  };

  // ── Dialogs ──
  /** Opens a dialog with what build(close) returns; resolves with what close is given. */
  const dialog = (title, build) => new Promise((resolve) => {
    let answer;
    const id = newId();
    const d = el("dialog", { "aria-labelledby": id });
    const close = (value) => { answer = value; d.close(); };
    d.append(el("div", { class: "stack" }, el("h2", { id }, title), build(close)));
    d.addEventListener("close", () => { d.remove(); resolve(answer); });
    document.body.append(d);
    d.showModal();
  });
  const confirmed = (title, text, yes, cls) => dialog(title, (close) => [
    el("p", {}, text),
    el("div", { class: "bar" }, button(t("Cancelar", "Cancel"), () => close(false)), button(yes, () => close(true), cls || "main")),
  ]);

  // ── The entry being edited ──
  let dirty = null; // { fields: Set, slugs: Set } with something not saved
  const touch = (kind, name) => {
    dirty = dirty || { fields: new Map(), slugs: new Set() };
    if (kind === "slug") dirty.slugs.add(name);
    else {
      if (!dirty.fields.has(name.field)) dirty.fields.set(name.field, new Set());
      dirty.fields.get(name.field).add(name.locale || "");
    }
    paintState();
  };
  const mayLeave = async () => {
    if (!dirty) return true;
    const yes = await confirmed(t("Hay cambios sin guardar", "There are unsaved changes"), t("Si sigues, se pierden.", "If you go on, they are lost."), t("Descartar los cambios", "Discard the changes"), "wrong");
    if (yes) dirty = null;
    return yes;
  };
  addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });

  const typeOf = (name) => state.types.find((x) => x.name === name);
  const nameOf = (type) => type.label || type.name;
  const inLocale = (type, v) => (v && typeof v === "object" ? v[type.defaultLocale] ?? Object.values(v)[0] : undefined);
  const titleOf = (entry) => {
    const type = typeOf(entry.type);
    if (type) {
      const texts = type.fields.filter((f) => f.type === "String" || f.type === "Text");
      const first = texts.find((f) => f.name === type.slugFrom);
      for (const f of first ? [first, ...texts] : texts) {
        const v = f.localized ? inLocale(type, entry.fields[f.name]) : entry.fields[f.name];
        if (typeof v === "string" && v.trim()) return v.length > 120 ? v.slice(0, 120) + "…" : v;
      }
    }
    return t("Sin título", "Untitled");
  };
  const statusText = (e) => {
    const now = { draft: t("Borrador, nadie lo ve", "Draft, nobody sees it"), published: t("Publicada", "Published"), modified: t("Publicada, con cambios sin publicar", "Published, with unpublished changes") }[e.status];
    const next = [
      e.publishAt && t("sale el ", "goes out on ") + date(e.publishAt),
      e.unpublishAt && t("se retira el ", "comes down on ") + date(e.unpublishAt),
    ].filter(Boolean);
    return [now, ...next].join("; ");
  };

  // ── Rich text ──
  const MARKS = { bold: "strong", italic: "em" };
  const safeLink = (href) => typeof href === "string" && /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(href);
  const toDom = (node) => {
    const kids = () => (node.content || []).map(toDom);
    switch (node.type) {
      case "doc": return kids();
      case "paragraph": { const k = kids(); return el("p", {}, k.length ? k : el("br")); }
      case "heading": return el(node.attrs.level === 2 ? "h2" : "h3", {}, kids());
      case "blockquote": return el("blockquote", {}, kids());
      case "bulletList": return el("ul", {}, kids());
      case "orderedList": return el("ol", {}, kids());
      case "listItem": return el("li", {}, kids());
      case "hardBreak": return el("br");
      case "text": {
        let out = document.createTextNode(node.text);
        for (const m of node.marks || []) {
          if (m.type === "link") { if (!safeLink(m.attrs.href)) throw new Error("link"); out = el("a", { href: m.attrs.href }, out); }
          else if (MARKS[m.type]) out = el(MARKS[m.type], {}, out);
          else throw new Error("mark");
        }
        return out;
      }
      default: throw new Error("node");
    }
  };
  const sameMarks = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
  const inline = (node, marks, out) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) {
        const text = c.data.replace(/[\u200b\n]/g, "").replace(/\u00a0/g, " ");
        if (!text) continue;
        const last = out[out.length - 1];
        if (last && last.type === "text" && sameMarks(last.marks, marks)) last.text += text;
        else out.push({ type: "text", ...(marks.length ? { marks } : {}), text });
      } else if (c.nodeType === 1) {
        const tag = c.tagName;
        const add = (m) => inline(c, marks.some((x) => x.type === m.type) ? marks : [m, ...marks], out);
        if (tag === "BR") out.push({ type: "hardBreak" });
        else if (tag === "STRONG" || tag === "B") add({ type: "bold" });
        else if (tag === "EM" || tag === "I") add({ type: "italic" });
        else if (tag === "A" && safeLink(c.getAttribute("href"))) add({ type: "link", attrs: { href: c.getAttribute("href") } });
        else inline(c, marks, out);
      }
    }
    return out;
  };
  const BLOCKS = { P: "paragraph", DIV: "paragraph", H1: "heading", H2: "heading", H3: "heading", BLOCKQUOTE: "blockquote", UL: "bulletList", OL: "orderedList" };
  const isBlock = (n) => n.nodeType === 1 && BLOCKS[n.tagName];
  const line = (type, content, attrs) => {
    // The browser ends an empty or broken line with a br that is not part of the text.
    if (content.length && content[content.length - 1].type === "hardBreak") content.pop();
    return { type, ...(attrs ? { attrs } : {}), ...(content.length ? { content } : {}) };
  };
  const blocksOf = (parent) => {
    const out = [];
    let loose = [];
    const flush = () => {
      if (!loose.length) return;
      const box = { childNodes: loose };
      const content = inline(box, [], []);
      if (content.length) out.push(line("paragraph", content));
      loose = [];
    };
    for (const n of parent.childNodes) {
      if (!isBlock(n)) { loose.push(n); continue; }
      flush();
      const kind = BLOCKS[n.tagName];
      if (kind === "heading") out.push(line(kind, inline(n, [], []), { level: n.tagName === "H3" ? 3 : 2 }));
      else if (kind === "bulletList" || kind === "orderedList") {
        const items = [...n.children].filter((x) => x.tagName === "LI").map((x) => {
          const content = blocksOf(x);
          return { type: "listItem", content: content.length ? content : [{ type: "paragraph" }] };
        });
        if (items.length) out.push({ type: kind, content: items });
      } else if (kind === "blockquote") { const c = blocksOf(n); if (c.length) out.push({ type: kind, content: c }); }
      else if ([...n.childNodes].some(isBlock)) out.push(...blocksOf(n));
      else out.push(line(kind, inline(n, [], [])));
    }
    flush();
    return out;
  };
  const toDoc = (paper) => ({ type: "doc", content: blocksOf(paper) });
  /** Compared without the order of keys, which means nothing. */
  const stable = (v) => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x);
  const drawable = (v) => {
    if (v === undefined) return [el("p", {}, el("br"))];
    if (!v || v.type !== "doc") return null;
    try {
      const nodes = [toDom(v)].flat();
      const box = el("div", {}, nodes);
      return stable(toDoc(box)) === stable(v) ? nodes : null;
    } catch (_e) { return null; }
  };
  const richEditor = (id, value, label, change, describedby) => {
    const nodes = drawable(value);
    if (!nodes) return null;
    const paper = el("div", { class: "paper", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-labelledby": label, "aria-describedby": describedby, id }, nodes);
    try { document.execCommand("defaultParagraphSeparator", false, "p"); document.execCommand("styleWithCSS", false, "false"); } catch (_e) { /* old browsers */ }
    const changed = () => {
      const doc = toDoc(paper);
      const blank = !doc.content.some((b) => b.content);
      change(blank ? null : doc);
    };
    paper.addEventListener("input", changed);
    paper.addEventListener("paste", (e) => {
      e.preventDefault();
      document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
    });
    paper.addEventListener("drop", (e) => e.preventDefault());
    const tools = [];
    const tool = (text, name, run, on) => {
      const b = button(text, () => { paper.focus(); run(); changed(); paint(); }, "", { "aria-label": name, title: name, "aria-pressed": on ? "false" : undefined });
      b.addEventListener("mousedown", (e) => e.preventDefault()); // the selection stays
      tools.push([b, on]);
      return b;
    };
    const cmd = (name, arg) => () => document.execCommand(name, false, arg);
    const inBlock = (tag) => () => {
      let n = getSelection().anchorNode;
      while (n && n !== paper) { if (n.tagName === tag) return true; n = n.parentNode; }
      return false;
    };
    const block = (tag) => () => document.execCommand("formatBlock", false, inBlock(tag)() ? "p" : tag.toLowerCase());
    const paint = () => {
      if (!paper.contains(getSelection().anchorNode)) return;
      for (const [b, on] of tools) if (on) b.setAttribute("aria-pressed", String(on()));
    };
    const link = async () => {
      const sel = getSelection();
      if (!sel.rangeCount || !paper.contains(sel.anchorNode)) return say(t("Selecciona antes el texto del enlace.", "Select the link's text first."));
      const range = sel.getRangeAt(0).cloneRange();
      if (range.collapsed) return say(t("Selecciona antes el texto del enlace.", "Select the link's text first."));
      const href = await dialog(t("Enlace", "Link"), (close) => {
        const field = newId();
        const input = el("input", { id: field, inputmode: "url", autocapitalize: "none", spellcheck: "false", placeholder: "https://" });
        return el("form", { onsubmit: (e) => {
          e.preventDefault();
          const v = input.value.trim();
          if (v && !safeLink(v)) { input.classList.add("bad-value"); input.setAttribute("aria-invalid", "true"); input.focus(); return; }
          close(v);
        } }, el("div", { class: "field" }, el("label", { for: field }, t("Dirección (vacía, quita el enlace)", "Address (empty removes the link)")), input),
        el("div", { class: "bar" }, button(t("Cancelar", "Cancel"), () => close()), el("button", { class: "main" }, t("Poner el enlace", "Set the link"))));
      });
      if (href === undefined) return;
      paper.focus();
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand(href ? "createLink" : "unlink", false, href);
      changed();
    };
    const linkButton = button(t("Enlace", "Link"), doing(link));
    linkButton.addEventListener("mousedown", (e) => e.preventDefault());
    paper.addEventListener("keyup", paint);
    paper.addEventListener("mouseup", paint);
    return el("div", { class: "rich" },
      el("div", { class: "bar", role: "group", "aria-label": t("Formato", "Formatting") },
        tool(el("strong", {}, t("N", "B")), t("Negrita", "Bold"), cmd("bold"), () => document.queryCommandState("bold")),
        tool(el("em", {}, t("C", "I")), t("Cursiva", "Italic"), cmd("italic"), () => document.queryCommandState("italic")),
        tool(t("Título", "Heading"), t("Título", "Heading"), block("H2"), inBlock("H2")),
        tool(t("Subtítulo", "Subheading"), t("Subtítulo", "Subheading"), block("H3"), inBlock("H3")),
        tool(t("Lista", "List"), t("Lista", "List"), cmd("insertUnorderedList"), inBlock("UL")),
        tool("1. 2. 3.", t("Lista numerada", "Numbered list"), cmd("insertOrderedList"), inBlock("OL")),
        tool(t("Cita", "Quote"), t("Cita", "Quote"), block("BLOCKQUOTE"), inBlock("BLOCKQUOTE")),
        linkButton),
      paper);
  };

  // ── One field ──
  const two = (n) => String(n).padStart(2, "0");
  const localTime = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + "T" + two(d.getHours()) + ":" + two(d.getMinutes());
  };
  const picker = (f, value, change, ctl) => {
    const many = f.type === "Relation";
    let chosen = many ? [...(value || [])] : value ? [value] : [];
    const list = el("ul", { class: "chips" });
    const found = el("div", { class: "field" });
    const names = new Map();
    const paint = () => list.replaceChildren(...chosen.map((id) => {
      const label = el("span", {}, names.get(id) || "…");
      if (!names.has(id)) {
        send("GET", E(id)).then((e) => { names.set(id, titleOf(e)); }, () => { names.set(id, t("Entrada borrada (", "Deleted entry (") + id + ")"); }).then(() => { label.textContent = names.get(id); });
      }
      return el("li", {}, label, button(t("Quitar", "Remove"), () => { chosen = chosen.filter((x) => x !== id); done(); }, "plain"));
    }));
    const done = () => { paint(); change(many ? (chosen.length ? [...chosen] : null) : chosen[0] || null); };
    let turn = 0;
    const search = el("input", { ...ctl, type: "search", placeholder: t("Busca por palabras", "Search by words"), maxlength: 200 });
    const look = async () => {
      const mine = ++turn;
      const { results } = await send("GET", "/zen/cms/entries?limit=8&type=" + encodeURIComponent(f.targetClass) + (search.value.trim() ? "&q=" + encodeURIComponent(search.value.trim()) : ""));
      if (mine !== turn) return;
      found.replaceChildren(...results.filter((e) => !chosen.includes(e.objectId)).map((e) =>
        button(titleOf(e), () => { names.set(e.objectId, titleOf(e)); chosen = many ? [...chosen, e.objectId] : [e.objectId]; found.replaceChildren(); search.value = ""; done(); }, "", { "aria-label": t("Elegir ", "Choose ") + titleOf(e) })));
      if (!results.length) found.replaceChildren(el("p", { class: "soft" }, t("No hay entradas con esas palabras.", "No entries have those words.")));
    };
    let wait;
    search.addEventListener("input", () => { clearTimeout(wait); wait = setTimeout(() => look().catch((e) => say(e.message)), 300); });
    paint();
    return el("div", { class: "field" }, list, el("div", { class: "bar" }, search), button(t("Ver las últimas", "Show the latest"), doing(look), "plain"), found);
  };
  const filePicker = (f, value, change, ctl, open, locale) => {
    const shown = el("div", { class: "field" });
    const paint = (v, url) => {
      const image = url && /\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(v.name + "?");
      shown.replaceChildren(...(v ? [
        ...(image ? [el("img", { class: "picture", src: url, alt: "" })] : []),
        el("div", { class: "bar" }, url && /^https?:/.test(url) ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, v.name) : el("span", {}, v.name),
          button(t("Quitar", "Remove"), () => { change(null); paint(null); }, "plain")),
      ] : []));
    };
    paint(value);
    if (value && state.entry.objectId) {
      send("GET", E(state.entry.objectId) + "/preview?locale=" + encodeURIComponent(locale)).then((p) => {
        const now = p.fields[f.name];
        if (now && now.name === value.name && shown.isConnected && shown.childElementCount) paint(value, now.url);
      }, () => {});
    }
    const input = el("input", { ...ctl, type: "file" });
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      input.disabled = true;
      try {
        const up = await send("POST", "/files/" + encodeURIComponent(file.name), file);
        // The file of a public field is for the readers of the site; until it is open the entry cannot go out.
        if (open) await send("PUT", "/zen/files/" + encodeURIComponent(up.name) + "/acl", { ACL: { "*": { read: true }, [state.me.userId]: { read: true, write: true } } });
        const v = { __type: "File", name: up.name };
        change(v);
        paint(v, up.url);
      } catch (e) { say(e.message); } finally { input.disabled = false; input.value = ""; }
    });
    return el("div", { class: "field" }, shown, input);
  };
  const fieldView = (type, f, locale) => {
    const id = newId(), labelId = newId(), helpId = newId();
    const where = { field: f.name, locale: f.localized ? locale : "" };
    // Always the entry on screen now: saving puts the server's answer in its place.
    const get = () => (f.localized ? (state.entry.fields[f.name] || {})[locale] : state.entry.fields[f.name]);
    const set = (v) => {
      if (f.localized) state.entry.fields[f.name] = { ...state.entry.fields[f.name], [locale]: v === null ? undefined : v };
      else state.entry.fields[f.name] = v === null ? undefined : v;
      broken.delete(id);
      touch("field", where);
    };
    const value = get();
    const open = type.public && !f.private;
    const notes = [
      f.description,
      f.type === "File" && open && t("Cualquiera que tenga su dirección podrá abrirlo.", "Anyone with its address will be able to open it."),
      f.localized && locale !== type.defaultLocale && t("Vacío, sale el texto en ", "Left empty, readers get it in ") + type.defaultLocale + ".",
    ].filter(Boolean);
    const ctl = { id, "aria-describedby": notes.length ? helpId : undefined, disabled: !state.me.edit };
    const label = [f.label || f.name, el("span", { class: "tag" }, [
      f.required && t(" obligatorio", " required"),
      f.private && t(" solo lo ven los editores", " only editors see it"),
      f.localized && type.locales.length > 1 && " " + locale,
    ].filter(Boolean).join(","))];
    const help = notes.length ? el("p", { id: helpId, class: "soft small" }, notes.join(" ")) : null;
    const text = (props, parse) => {
      const input = el(props.tag || "input", { ...ctl, ...props, tag: undefined });
      input.addEventListener("input", () => {
        input.classList.remove("bad-value");
        input.removeAttribute("aria-invalid");
        if (input.value === "" && !input.validity.badInput) return set(null);
        const v = parse ? parse(input.value) : input.value;
        if (v === undefined || input.validity.badInput) {
          touch("field", where);
          broken.set(id, f.label || f.name);
        } else set(v);
      });
      input.addEventListener("blur", () => {
        const wrong = broken.has(id);
        input.classList.toggle("bad-value", wrong);
        if (wrong) input.setAttribute("aria-invalid", "true");
      });
      return input;
    };
    const wrap = (control) => el("div", { class: "field" }, el("label", { for: id, id: labelId }, label), help, control);
    const json = (why) => [
      why && el("p", { class: "soft small" }, why),
      text({ tag: "textarea", class: "code", rows: 8, spellcheck: "false", value: value === undefined ? "" : JSON.stringify(value, null, 2) }, (v) => { try { return JSON.parse(v); } catch (_e) { return undefined; } }),
    ];
    switch (f.type) {
      case "String": return wrap(text({ value: value ?? "", maxlength: f.maxLength || 1000 }));
      case "Text": return wrap(text({ tag: "textarea", value: value ?? "", maxlength: f.maxLength || 100000 }));
      case "Email": return wrap(text({ type: "email", value: value ?? "", autocapitalize: "none" }));
      case "URL": return wrap(text({ type: "url", value: value ?? "", placeholder: "https://", autocapitalize: "none", spellcheck: "false" }));
      case "Number": return wrap(text({ type: "number", step: "any", value: value ?? "" }, Number));
      case "Date": return wrap(text({ type: "date", value: value ?? "" }));
      case "DateTime": return wrap(text({ type: "datetime-local", value: value ? localTime(value) : "" }, (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? undefined : d.toISOString(); }));
      case "Boolean": {
        const box = el("input", { ...ctl, type: "checkbox", checked: value === true, onchange: () => set(box.checked) });
        return el("div", { class: "field" }, el("div", { class: "check" }, box, el("label", { for: id }, label)), help);
      }
      case "Select": {
        const s = el("select", { ...ctl, onchange: () => set(s.value || null) }, el("option", { value: "" }, t("Sin elegir", "Not chosen")), f.options.map((o) => el("option", { value: o.value }, o.label || o.value)));
        s.value = value ?? "";
        return wrap(s);
      }
      case "MultiSelect": {
        const on = new Set(value || []);
        return el("fieldset", { disabled: !state.me.edit, "aria-describedby": ctl["aria-describedby"] }, el("legend", {}, label), help, f.options.map((o) => {
          const one = newId();
          const box = el("input", { id: one, type: "checkbox", checked: on.has(o.value), onchange: () => { if (box.checked) on.add(o.value); else on.delete(o.value); set(on.size ? f.options.map((x) => x.value).filter((x) => on.has(x)) : null); } });
          return el("div", { class: "check" }, box, el("label", { for: one }, o.label || o.value));
        }));
      }
      case "Array": return wrap([el("p", { class: "soft small" }, t("Uno por línea.", "One per line.")), text({ tag: "textarea", value: (value || []).join("\n") }, (v) => { const all = v.split("\n").map((x) => x.trim()).filter(Boolean); return all.length ? all : null; })]);
      case "Pointer": case "Relation": return wrap(state.me.edit ? picker(f, value, set, ctl) : el("p", {}, String([value || []].flat().length)));
      case "File": return wrap(filePicker(f, value, set, ctl, open, locale));
      case "RichText": {
        const visual = state.me.edit && richEditor(id, value, labelId, set, ctl["aria-describedby"]);
        if (visual) return el("div", { class: "field" }, el("span", { id: labelId, class: "name" }, el("strong", {}, label[0]), label[1]), help, visual);
        return wrap(json(state.me.edit && t("Lo escribió otro editor: aquí se cambia su JSON, para no perder nada.", "Another editor wrote it: here you change its JSON, so nothing is lost.")));
      }
      default: return wrap(json());
    }
  };
  const broken = new Map(); // fields whose text is not a value yet

  // ── The page of an entry ──
  let statusBox, saveButton, publishButton;
  const paintState = () => {
    const e = state.entry;
    if (!statusBox || !e) return;
    const shown = e.objectId ? e.status : "draft";
    statusBox.replaceChildren(el("span", { class: "mark " + shown, "aria-hidden": "true" }),
      el("span", {}, e.objectId ? statusText(e) : t("Entrada nueva, sin guardar", "New entry, not saved")),
      el("span", { class: "soft small" }, dirty ? t("Tienes cambios sin guardar.", "You have unsaved changes.") : e.updatedAt ? t("Guardada el ", "Saved on ") + date(e.updatedAt) : ""));
    if (e.scheduleError) statusBox.append(el("span", {}), el("span", { class: "trouble" }, t("La publicación programada falló: ", "The scheduled publication failed: ") + (e.scheduleError.message || JSON.stringify(e.scheduleError))));
    if (saveButton) saveButton.disabled = !dirty;
    if (publishButton) publishButton.disabled = e.status === "published" && !dirty;
  };
  const save = async () => {
    const e = state.entry;
    if (!dirty && e.objectId) return e;
    if (broken.size) throw new Error(t("Revisa antes: ", "Fix first: ") + [...broken.values()].join(", ") + ".");
    const type = typeOf(e.type);
    const fields = {};
    for (const [name, locales] of dirty ? dirty.fields : []) {
      const f = type.fields.find((x) => x.name === name);
      const v = e.fields[name];
      fields[name] = f.localized ? Object.fromEntries([...locales].map((l) => [l, (v && v[l]) ?? null])) : v ?? null;
    }
    const slug = Object.fromEntries([...(dirty ? dirty.slugs : [])].map((l) => [l, e.slug[l] || null]));
    const body = { fields, ...(Object.keys(slug).length ? { slug } : {}) };
    let next;
    const sent = dirty;
    try {
      next = e.objectId ? await send("PUT", E(e.objectId), { ...body, rev: e.rev }) : await send("POST", "/zen/cms/entries", { type: e.type, ...body });
    } catch (err) {
      if (err.status === 409 && e.objectId) return await conflict(err);
      throw err;
    }
    if (dirty === sent) dirty = null;
    const made = !e.objectId;
    adopt(next, made);
    if (made) { history.replaceState(null, "", "#/entry/" + next.objectId); }
    return next;
  };
  const conflict = async (err) => {
    const yes = await confirmed(t("Alguien cambió esta entrada", "Somebody changed this entry"), t("Se guardó otra versión mientras editabas. Puedes copiar tu texto antes de cargarla.", "Another version was saved while you were editing. You can copy your text before loading it."), t("Cargar la última versión", "Load the latest version"));
    if (yes) { dirty = null; await showEntry(state.entry.objectId); }
    err.message = t("No se ha guardado.", "Not saved.");
    throw err;
  };
  /** Takes what the server answered as the entry on screen, without redrawing the fields. */
  const adopt = (next, redraw) => {
    const sameFields = !dirty;
    if (sameFields) state.entry = next;
    else Object.assign(state.entry, { ...next, fields: state.entry.fields, slug: state.entry.slug });
    const at = state.rows.findIndex((r) => r.objectId === next.objectId);
    if (at >= 0) state.rows[at] = next;
    else if (state.type && state.type.name === next.type) state.rows.unshift(next);
    paintRows();
    if (redraw) paintEntry();
    else { paintState(); paintSlug(); }
  };
  let paintSlug = () => {};
  const scheduleDialog = async () => {
    const e = await save();
    const answer = await dialog(t("Programar", "Schedule"), (close) => {
      const a = newId(), b = newId();
      const out = el("input", { id: a, type: "datetime-local", value: e.publishAt ? localTime(e.publishAt) : "" });
      const down = el("input", { id: b, type: "datetime-local", value: e.unpublishAt ? localTime(e.unpublishAt) : "" });
      return el("form", { onsubmit: (x) => { x.preventDefault(); close({ publishAt: out.value ? new Date(out.value).toISOString() : null, unpublishAt: down.value ? new Date(down.value).toISOString() : null }); } },
        el("p", { class: "soft" }, t("Sale el borrador tal como está ahora. Las horas son las de este dispositivo.", "The draft goes out as it is now. Times are this device's.")),
        el("div", { class: "field" }, el("label", { for: a }, t("Publicar el", "Publish on")), out),
        el("div", { class: "field" }, el("label", { for: b }, t("Retirar el", "Take down on")), down),
        el("div", { class: "bar" }, button(t("Cancelar", "Cancel"), () => close()), el("button", { class: "main" }, t("Guardar las fechas", "Save the dates"))));
    });
    if (!answer) return;
    adopt(await send("POST", E(e.objectId) + "/schedule", { ...answer, rev: e.rev }));
    say(t("Fechas guardadas.", "Dates saved."));
  };
  const historyDialog = async () => {
    const e = state.entry;
    const { results } = await send("GET", E(e.objectId) + "/versions?limit=50");
    const chosen = await dialog(t("Versiones publicadas", "Published versions"), (close) => [
      results.length
        ? el("ul", { class: "history" }, results.map((v) => el("li", {}, el("span", {}, t("Versión ", "Version ") + v.version + ", " + date(v.publishedAt)),
          state.me.edit && button(t("Copiar al borrador", "Copy to the draft"), () => close(v.version)))))
        : el("p", {}, t("Aún no se ha publicado.", "Not published yet.")),
      el("div", { class: "bar" }, button(t("Cerrar", "Close"), () => close())),
    ]);
    if (!chosen || !(await mayLeave())) return;
    broken.clear();
    adopt(await send("POST", E(e.objectId) + "/versions/" + chosen + "/restore", { rev: state.entry.rev }), true);
    say(t("La versión " + chosen + " está en el borrador. Los lectores no la ven hasta que publiques.", "Version " + chosen + " is in the draft. Readers do not see it until you publish."));
  };
  const linkDialog = async () => {
    const e = await save();
    await dialog(t("Enlace de vista previa", "Preview link"), (close) => {
      const a = newId(), b = newId();
      const days = el("select", { id: a }, [[1, t("1 día", "1 day")], [7, t("7 días", "7 days")], [30, t("30 días", "30 days")]].map(([n, text]) => el("option", { value: n }, text)));
      days.value = "7";
      const out = el("div", { class: "field", hidden: true });
      return [
        el("p", {}, t("Quien lo tenga verá el borrador, aunque no tenga cuenta, tal como esté al abrirlo. No verá los campos solo para editores.", "Whoever has it sees the draft without an account, as it is when they open it. Fields only for editors are not shown.")),
        el("div", { class: "field" }, el("label", { for: a }, t("Vale durante", "It works for")), days),
        out,
        el("div", { class: "bar" },
          button(t("Anular los enlaces", "Cancel the links"), doing(async () => { await send("DELETE", E(e.objectId) + "/preview-link"); out.hidden = true; say(t("Los enlaces anteriores ya no abren.", "Earlier links no longer open.")); }), "wrong"),
          button(t("Cerrar", "Close"), () => close()),
          button(t("Crear enlace", "Create link"), doing(async () => {
            const link = await send("POST", E(e.objectId) + "/preview-link", { expiresIn: Number(days.value) * 86400 });
            const input = el("input", { id: b, readonly: true, value: link.url, onfocus: () => input.select() });
            out.replaceChildren(el("label", { for: b }, t("Enlace, hasta el ", "Link, until ") + date(link.expiresAt)), input,
              button(t("Copiar", "Copy"), doing(async () => { try { await navigator.clipboard.writeText(link.url); say(t("Enlace copiado.", "Link copied.")); } catch (_e) { input.focus(); say(t("Cópialo con el teclado.", "Copy it with the keyboard.")); } })));
            out.hidden = false;
            input.focus();
          }), "main")),
      ];
    });
  };
  const publish = async () => {
    const e = await save();
    adopt(await send("POST", E(e.objectId) + "/publish", { rev: e.rev }));
    say(t("Publicada.", "Published."));
  };
  const paintEntry = () => {
    const e = state.entry;
    const page = document.querySelector(".page");
    if (!page) return;
    if (!e) {
      page.replaceChildren(el("div", { class: "empty" },
        el("h1", {}, state.type ? nameOf(state.type) : t("No hay tipos de contenido", "There are no content types")),
        el("p", { class: "soft" }, state.type ? state.type.description || t("Elige una entrada de la lista para editarla.", "Choose an entry in the list to edit it.") : state.me.types ? t("Crea el primero: dice qué campos tienen sus entradas.", "Create the first one: it says which fields its entries have.") : t("Los crea quien tiene el permiso cms:types; después aparecen aquí.", "Whoever holds the permission cms:types creates them; then they show up here.")),
        !state.type && state.me.types && button(t("Crear tipo", "Create type"), () => go("#/new-type"), "main"),
        state.type && state.me.edit && button(t("Crear entrada", "Create entry"), () => go("#/new/" + state.type.name), "main")));
      return;
    }
    const type = typeOf(e.type);
    const { me } = state;
    if (!type.locales.includes(saved.locale)) keep({ locale: type.defaultLocale });
    const locale = saved.locale;
    statusBox = el("div", { class: "state" });
    saveButton = me.edit ? button(t("Guardar", "Save"), doing(async () => { await save(); say(t("Guardada.", "Saved.")); }), me.publish ? "" : "main") : null;
    publishButton = me.publish ? button(t("Publicar", "Publish"), doing(publish), "main") : null;
    const slugId = newId();
    const slug = type.slug ? el("input", { id: slugId, maxlength: 128, disabled: !me.edit, autocapitalize: "none", spellcheck: "false", pattern: "[a-z0-9]+(-[a-z0-9]+)*" }) : null;
    paintSlug = () => { if (slug && document.activeElement !== slug) slug.value = (state.entry.slug || {})[locale] || ""; };
    if (slug) slug.addEventListener("input", () => { state.entry.slug = { ...state.entry.slug, [locale]: slug.value.trim() }; touch("slug", locale); });
    broken.clear();
    const localized = type.locales.length > 1 && (type.slug || type.fields.some((f) => f.localized));
    page.replaceChildren(
      el("div", { class: "head" },
        el("a", { class: "back", href: "#/type/" + type.name }, t("Volver a la lista", "Back to the list")),
        el("h1", { tabindex: "-1" }, e.objectId ? titleOf(e) : t("Entrada nueva: ", "New entry: ") + nameOf(type)),
        statusBox),
      el("div", { class: "bar actions" },
        publishButton, saveButton,
        e.objectId && me.edit && button(t("Vista previa", "Preview link"), doing(linkDialog), "plain"),
        e.objectId && me.publish && button(t("Programar", "Schedule"), doing(scheduleDialog), "plain"),
        e.objectId && button(t("Versiones", "Versions"), doing(historyDialog), "plain"),
        e.objectId && me.publish && e.publishedVersion && button(t("Retirar", "Take down"), doing(async () => {
          if (!(await confirmed(t("Retirar esta entrada", "Take this entry down"), t("Los lectores dejan de verla. El borrador y las versiones se quedan.", "Readers stop seeing it. The draft and the versions stay."), t("Retirar", "Take down")))) return;
          adopt(await send("POST", E(e.objectId) + "/unpublish", { rev: state.entry.rev }), !dirty);
          say(t("Retirada.", "Taken down."));
        }), "plain"),
        e.objectId && me.edit && button(t("Borrar", "Delete"), doing(async () => {
          if (!(await confirmed(t("Borrar esta entrada", "Delete this entry"), t("Se borra con todas sus versiones y no se puede recuperar.", "It is deleted with all its versions and cannot be recovered."), t("Borrar para siempre", "Delete for good"), "wrong"))) return;
          await send("DELETE", E(e.objectId));
          dirty = null;
          state.rows = state.rows.filter((r) => r.objectId !== e.objectId);
          go("#/type/" + type.name);
          say(t("Borrada.", "Deleted."));
        }), "plain")),
      el("form", { class: "fields", onsubmit: (x) => { x.preventDefault(); if (saveButton && !saveButton.disabled) saveButton.click(); } },
        localized && el("div", { class: "tongues", role: "group", "aria-label": t("Idioma que editas", "Language you are editing") }, type.locales.map((l) => button(l, () => { keep({ locale: l }); paintEntry(); }, "", { "aria-pressed": String(l === locale) }))),
        type.fields.map((f) => fieldView(type, f, locale)),
        slug && el("div", { class: "field" }, el("label", { for: slugId }, t("Dirección en la web", "Web address"), type.locales.length > 1 && el("span", { class: "tag" }, " " + locale)),
          el("p", { class: "soft small" }, type.slugFrom ? t("Vacía, se hace a partir del título. Minúsculas, números y guiones.", "Left empty, it is made from the title. Lowercase letters, digits and hyphens.") : t("Minúsculas, números y guiones.", "Lowercase letters, digits and hyphens.")), slug),
        el("button", { hidden: true })));
    paintSlug();
    paintState();
  };

  // ── Content types ──
  const KINDS = [
    ["String", t("Texto corto", "Short text")], ["Text", t("Texto largo", "Long text")], ["RichText", t("Texto con formato", "Formatted text")],
    ["Number", t("Número", "Number")], ["Boolean", t("Sí o no", "Yes or no")], ["Date", t("Fecha", "Date")], ["DateTime", t("Fecha y hora", "Date and time")],
    ["Email", t("Correo", "Email")], ["URL", t("Enlace", "Link")], ["File", t("Archivo", "File")],
    ["Select", t("Una opción de una lista", "One choice from a list")], ["MultiSelect", t("Varias opciones de una lista", "Several choices from a list")],
    ["Array", t("Lista de textos", "List of texts")], ["Pointer", t("Otra entrada", "Another entry")], ["Relation", t("Varias entradas", "Several entries")], ["JSON", "JSON"],
  ];
  const showTypes = () => shell(
    el("div", { class: "head" }, el("h1", { tabindex: "-1" }, t("Tipos de contenido", "Content types")),
      el("p", { class: "soft" }, t("Cada tipo dice qué campos tienen sus entradas. Son los mismos para todos los clientes.", "Each type says which fields its entries have. They are the same for every customer.")),
      el("div", { class: "bar" }, button(t("Crear tipo", "Create type"), () => go("#/new-type"), "main"), el("a", { href: "#/" }, t("Volver al contenido", "Back to the content")))),
    state.types.length
      ? el("ul", { class: "rows" }, state.types.map((x) => el("li", {}, el("a", { href: "#/edit-type/" + x.name },
        el("span", { class: "mark " + (x.public ? "published" : ""), "aria-hidden": "true" }), el("span", { class: "name" }, nameOf(x)),
        el("span", { class: "soft small" }, [x.name, x.fields.length + (x.fields.length === 1 ? t(" campo", " field") : t(" campos", " fields")), x.public ? t("lo lee cualquiera", "anyone can read it") : t("solo editores", "editors only")].join(", "))))))
      : el("p", { class: "soft" }, t("Todavía no hay ninguno.", "There are none yet.")));

  const typeForm = async (name) => {
    const was = name ? await send("GET", "/zen/cms/types/" + encodeURIComponent(name)) : null;
    // With entries, what they already hold fixes part of the definition: the server refuses it, so it is not offered.
    const used = !!was && (await send("GET", "/zen/cms/entries?limit=1&count=1&type=" + encodeURIComponent(name))).count > 0;
    const type = was ? JSON.parse(JSON.stringify(was)) : { name: "", fields: [{ name: "title", type: "String", required: true, isNew: true }], locales: [spanish ? "es" : "en"], defaultLocale: spanish ? "es" : "en", public: false, singleton: false, slug: true, slugFrom: "title" };
    const changed = () => { dirty = dirty || { fields: new Map(), slugs: new Set() }; };
    const input = (label, props, help) => {
      const id = newId(), note = help && newId();
      const { tag, oninput, ...rest } = props;
      const control = el(tag || "input", { id, "aria-describedby": note || undefined, ...rest });
      control.addEventListener("input", () => { changed(); oninput(control.value); });
      return el("div", { class: "field" }, el("label", { for: id }, label), help && el("p", { id: note, class: "soft small" }, help), control);
    };
    const check = (label, on, set, props = {}) => {
      const id = newId();
      const box = el("input", { id, type: "checkbox", checked: on, ...props, onchange: () => { changed(); set(box.checked); } });
      return el("div", { class: "check" }, box, el("label", { for: id }, label));
    };
    const choose = (label, value, choices, set, props = {}, help) => {
      const id = newId(), note = help && newId();
      const s = el("select", { id, "aria-describedby": note || undefined, ...props, onchange: () => { changed(); set(s.value); } }, choices.map(([v, text]) => el("option", { value: v }, text)));
      s.value = value;
      return el("div", { class: "field" }, el("label", { for: id }, label), help && el("p", { id: note, class: "soft small" }, help), s);
    };
    const main = el("span", {}, type.defaultLocale);
    const list = el("div", { class: "stack" });
    const from = el("div");
    const paintFrom = () => {
      const can = type.fields.filter((f) => f.type === "String" && !f.private && f.name);
      if (!can.some((f) => f.name === type.slugFrom)) delete type.slugFrom;
      from.replaceChildren(type.slug ? choose(t("Hacer la dirección a partir de", "Make the address from"), type.slugFrom || "", [["", t("Nada: se escribe a mano", "Nothing: it is typed")], ...can.map((f) => [f.name, f.label || f.name])], (v) => { if (v) type.slugFrom = v; else delete type.slugFrom; }) : "");
    };
    const card = (f, i) => {
      const set = (key, v) => { if (v === "" || v === false || v === undefined) delete f[key]; else f[key] = v; };
      const old = !f.isNew;
      const title = el("h3", {}, f.label || f.name || t("Campo nuevo", "New field"));
      const retitle = () => { title.textContent = f.label || f.name || t("Campo nuevo", "New field"); paintFrom(); };
      const what = f.label || f.name || t("campo nuevo", "new field");
      const move = (by) => () => { type.fields.splice(i + by, 0, type.fields.splice(i, 1)[0]); changed(); paintList(i + by, by < 0 ? "up" : "down"); };
      return el("section", { class: "card", "data-field": i },
        el("div", { class: "bar" }, title,
          button("↑", move(-1), "plain up", { disabled: i === 0, "aria-label": t("Subir ", "Move up ") + what }),
          button("↓", move(1), "plain down", { disabled: i === type.fields.length - 1, "aria-label": t("Bajar ", "Move down ") + what }),
          button(t("Quitar", "Remove"), async () => {
            if (old && used && !(await confirmed(t("Quitar este campo", "Remove this field"), t("Al guardar el tipo, las entradas dejan de mostrarlo, también las publicadas.", "When you save the type, its entries stop showing it, the published ones too."), t("Quitar", "Remove"), "wrong"))) return;
            type.fields.splice(i, 1); changed(); paintList(Math.min(i, type.fields.length - 1), "remove");
          }, "plain remove", { disabled: type.fields.length === 1, "aria-label": t("Quitar ", "Remove ") + what })),
        el("div", { class: "pair" },
          input(t("Título", "Label"), { value: f.label || "", maxlength: 200, oninput: (v) => { set("label", v.trim()); retitle(); } }),
          input(t("Nombre en la API", "Name in the API"), { value: f.name || "", required: true, maxlength: 64, disabled: old, pattern: "[A-Za-z][A-Za-z0-9_]*", autocapitalize: "none", spellcheck: "false", oninput: (v) => { const was = f.name; f.name = v.trim(); if (type.slugFrom && type.slugFrom === was) type.slugFrom = f.name; retitle(); } })),
        choose(t("Qué guarda", "What it holds"), f.type, KINDS, (v) => { f.type = v; for (const k of ["options", "targetClass", "maxLength"]) delete f[k]; if (v === "Pointer" || v === "Relation") f.targetClass = type.name || (state.types[0] || {}).name; paintList(i, "kind"); }, { disabled: old && used, class: "kind" }),
        (f.type === "Select" || f.type === "MultiSelect") && input(t("Opciones, una por línea", "Choices, one per line"), { tag: "textarea", required: true, value: (f.options || []).map((o) => o.label && o.label !== o.value ? o.value + " | " + o.label : o.value).join("\n"), oninput: (v) => { f.options = v.split("\n").map((x) => x.trim()).filter(Boolean).map((x) => { const [value, ...rest] = x.split("|"); const label = rest.join("|").trim(); return { value: value.trim(), ...(label ? { label } : {}) }; }); } }, t("Para que se lea otra cosa: valor | texto.", "To show something else: value | text.")),
        (f.type === "Pointer" || f.type === "Relation") && choose(t("De qué tipo", "Of which type"), f.targetClass || "", [...new Set([...state.types.map((x) => x.name), ...(type.name ? [type.name] : [])])].map((x) => [x, typeOf(x) ? nameOf(typeOf(x)) : x]), (v) => { f.targetClass = v; }, { disabled: old && used }),
        (f.type === "String" || f.type === "Text") && input(t("Longitud máxima", "Longest"), { type: "number", min: 1, max: f.type === "String" ? 1000 : 100000, value: f.maxLength || "", oninput: (v) => set("maxLength", v ? Number(v) : undefined) }, t("Si no pones nada, ", "Left empty, ") + (f.type === "String" ? 1000 : 100000) + "."),
        input(t("Ayuda para quien edita", "Help for the editor"), { value: f.description || "", maxlength: 1000, oninput: (v) => set("description", v.trim()) }),
        el("div", { class: "bar" },
          check(t("Obligatorio", "Required"), f.required, (v) => set("required", v)),
          check(t("Distinto en cada idioma", "Different in each language"), f.localized, (v) => set("localized", v), { disabled: old && used }),
          check(t("Solo lo ven los editores", "Only editors see it"), f.private, (v) => { set("private", v); paintFrom(); })));
    };
    const paintList = (at, what) => {
      list.replaceChildren(...type.fields.map(card));
      paintFrom();
      if (at === undefined) return;
      const c = list.children[at];
      const b = what && c.querySelector("." + what);
      (b && !b.disabled ? b : c.querySelector("input:not(:disabled)")).focus();
    };
    const problem = el("p", { class: "trouble", role: "alert" });
    const saveType = doing(async () => {
      problem.textContent = "";
      const body = { ...type, fields: type.fields.map(({ isNew, ...f }) => f) };
      for (const k of ["createdAt", "updatedAt"]) delete body[k];
      try {
        const got = was ? await send("PUT", "/zen/cms/types/" + encodeURIComponent(name), body) : await send("POST", "/zen/cms/types", body);
        state.types = [...state.types.filter((x) => x.name !== got.name), got].sort((a, b) => (a.name < b.name ? -1 : 1));
        dirty = null;
        state.type = null;
        go("#/types");
        say(t("Tipo guardado.", "Type saved."));
      } catch (e) {
        problem.textContent = e.status === 409 && was ? t("Otra persona cambió este tipo mientras lo editabas. Vuelve a abrirlo para ver lo último.", "Somebody else changed this type while you were editing it. Open it again to see the latest.") : e.message;
        problem.scrollIntoView({ block: "center" });
      }
    });
    const saver = el("button", { class: "main" }, t("Guardar el tipo", "Save the type"));
    paintList();
    shell(
      el("div", { class: "head" }, el("a", { href: "#/types" }, t("Todos los tipos", "All types")), el("h1", { tabindex: "-1" }, was ? nameOf(was) : t("Tipo nuevo", "New type")),
        used && el("p", { class: "soft" }, t("Ya tiene entradas: no cambian lo que guarda cada campo, los idiomas de los campos ni el idioma principal.", "It already has entries: what each field holds, which fields are translated and the main language stay as they are."))),
      el("form", { class: "fields", onsubmit: (e) => { e.preventDefault(); saveType({ currentTarget: saver }); } },
        el("div", { class: "pair" },
          input(t("Título", "Label"), { value: type.label || "", maxlength: 200, oninput: (v) => { if (v.trim()) type.label = v.trim(); else delete type.label; } }),
          input(t("Nombre en la API", "Name in the API"), { value: type.name, required: true, maxlength: 64, disabled: !!was, pattern: "[a-z][a-z0-9]*(-[a-z0-9]+)*", autocapitalize: "none", spellcheck: "false", placeholder: "blog-post", oninput: (v) => { type.name = v.trim(); } })),
        input(t("Descripción", "Description"), { value: type.description || "", maxlength: 1000, oninput: (v) => { if (v.trim()) type.description = v.trim(); else delete type.description; } }),
        el("div", { class: "pair" },
          input(t("Idiomas", "Languages"), { value: type.locales.join(", "), required: true, autocapitalize: "none", spellcheck: "false", oninput: (v) => { type.locales = v.split(/[\s,]+/).filter(Boolean); if (!used && !type.locales.includes(type.defaultLocale)) type.defaultLocale = type.locales[0]; main.textContent = type.defaultLocale || ""; } }, t("Códigos separados por comas: es, en, pt-BR.", "Codes separated by commas: es, en, pt-BR.")),
          el("div", { class: "field" }, el("strong", {}, t("Idioma principal", "Main language")), el("p", { class: "soft small" }, used ? t("El que sale si falta una traducción.", "The one shown when a translation is missing.") : t("El primero de la lista. Sale si falta una traducción.", "The first one. Shown when a translation is missing.")), main)),
        el("fieldset", {}, el("legend", {}, t("Entradas", "Entries")),
          check(t("Cualquiera puede leer lo publicado, sin cuenta", "Anyone can read what is published, without an account"), type.public, (v) => { type.public = v; }),
          check(t("Una sola entrada, como los ajustes de una web", "A single entry, such as a site's settings"), type.singleton, (v) => { type.singleton = v; }, { disabled: used }),
          check(t("Con dirección propia en la web", "With its own web address"), type.slug, (v) => { type.slug = v; paintFrom(); }, { disabled: used }), from),
        el("h2", {}, t("Campos", "Fields")), list,
        el("div", {}, button(t("Añadir un campo", "Add a field"), () => { type.fields.push({ name: "", type: "String", isNew: true }); changed(); paintList(type.fields.length - 1); })),
        problem,
        el("div", { class: "bar" }, saver, button(t("Cancelar", "Cancel"), () => go("#/types"), "plain"),
          was && !used && button(t("Borrar el tipo", "Delete the type"), doing(async () => {
            if (!(await confirmed(t("Borrar este tipo", "Delete this type"), t("No tiene entradas. No se puede recuperar.", "It has no entries. It cannot be recovered."), t("Borrar para siempre", "Delete for good"), "wrong"))) return;
            await send("DELETE", "/zen/cms/types/" + encodeURIComponent(name));
            state.types = state.types.filter((x) => x.name !== name);
            dirty = null;
            state.type = null;
            go("#/types");
            say(t("Tipo borrado.", "Type deleted."));
          }), "wrong"))));
  };

  // ── The list ──
  const query = (skip) => "/zen/cms/entries?limit=30&skip=" + skip + "&type=" + encodeURIComponent(state.type.name) + (state.search ? "&q=" + encodeURIComponent(state.search) : "") + (state.status ? "&status=" + state.status : "");
  let listTurn = 0;
  const load = async (more) => {
    const mine = ++listTurn;
    const { results } = await send("GET", query(more ? state.rows.length : 0));
    if (mine !== listTurn) return;
    const had = new Set(more ? state.rows.map((r) => r.objectId) : []);
    state.rows = [...(more ? state.rows : []), ...results.filter((r) => !had.has(r.objectId))];
    state.more = results.length === 30;
    paintRows();
  };
  const paintRows = () => {
    const box = document.querySelector(".results");
    if (!box) return;
    const now = state.entry && state.entry.objectId;
    box.replaceChildren(
      state.rows.length
        ? el("ul", { class: "rows" }, state.rows.map((r) => el("li", {}, el("a", { href: "#/entry/" + r.objectId, "aria-current": r.objectId === now ? "true" : undefined },
          el("span", { class: "mark " + r.status, "aria-hidden": "true" }), el("span", { class: "name" }, titleOf(r)), el("span", { class: "soft small" }, statusText(r))))))
        : el("p", { class: "soft" }, state.search || state.status ? t("Ninguna entrada coincide. Prueba con menos palabras.", "No entry matches. Try fewer words.") : t("Todavía no hay entradas.", "There are no entries yet.")),
      state.more ? button(t("Ver más", "Show more"), doing(() => load(true))) : "");
  };
  /** The header, with what goes under it. */
  const page = (...under) => {
    const tenant = newId();
    const places = state.me.places;
    const place = places.length > 1 ? el("select", { id: tenant, onchange: async () => {
      const to = place.value;
      place.value = saved.tenant || "";
      if (!(await mayLeave())) return;
      keep({ tenant: to || null });
      Object.assign(state, { entry: null, type: null, search: "", status: "" });
      history.replaceState(null, "", location.pathname + location.search);
      start().catch((e) => say(e.message));
    } }, places.map((p) => el("option", { value: p.tenantId || "" }, p.name || p.tenantId || t("El proyecto", "The project")))) : null;
    if (place) place.value = saved.tenant || "";
    root.replaceChildren(
      el("header", { class: "top" }, el("strong", {}, places.length === 1 && places[0].name ? places[0].name : "Zenith CMS"),
        place && el("label", {}, t("Contenido de", "Content of"), place),
        el("span", { class: "soft" }, state.me.username || ""), state.me.types && el("a", { href: "#/types" }, t("Tipos de contenido", "Content types")), button(t("Salir", "Sign out"), leave, "plain")),
      ...under);
  };
  /** A page without the list of entries. */
  const shell = (...content) => page(el("main", { class: "page alone" }, content));
  const frame = () => {
    const search = newId(), status = newId(), type = newId();
    let wait;
    const input = el("input", { id: search, type: "search", value: state.search, maxlength: 200, enterkeyhint: "search", autocapitalize: "none" });
    input.addEventListener("input", () => { clearTimeout(wait); wait = setTimeout(() => { state.search = input.value.trim(); load().catch((e) => say(e.message)); }, 300); });
    const by = el("select", { id: status, onchange: () => { state.status = by.value; load().catch((e) => say(e.message)); } },
      [["", t("Todas", "All")], ["draft", t("Borradores", "Drafts")], ["published", t("Publicadas", "Published")], ["scheduled", t("Programadas", "Scheduled")]].map(([v, text]) => el("option", { value: v }, text)));
    by.value = state.status;
    const kinds = el("select", { id: type, onchange: () => { const to = kinds.value; kinds.value = state.type.name; go("#/type/" + to); } }, state.types.map((x) => el("option", { value: x.name }, nameOf(x))));
    if (state.type) kinds.value = state.type.name;
    page(
      el("div", { class: "desk" + (state.entry ? " open" : "") },
        el("nav", { class: "shelf", "aria-label": t("Entradas", "Entries") },
          state.type && el("div", { class: "tools" },
            state.types.length > 1 ? el("div", { class: "field" }, el("label", { for: type }, t("Tipo de contenido", "Content type")), kinds) : el("h2", {}, nameOf(state.type)),
            el("div", { class: "field" }, el("label", { for: search }, t("Buscar", "Search")), input),
            el("div", { class: "field" }, el("label", { for: status }, t("Mostrar", "Show")), by),
            state.me.edit && button(t("Crear entrada", "Create entry"), () => go("#/new/" + state.type.name))),
          el("div", { class: "results" })),
        el("main", { class: "page" })));
    paintRows();
    paintEntry();
  };

  // ── Where we are: #/type/<name>, #/new/<name>, #/entry/<id>, #/types, #/edit-type/<name>, #/new-type ──
  let here = "";
  const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
  const showEntry = async (id) => {
    const e = await send("GET", E(id));
    if (!typeOf(e.type)) throw new Error(t("Esta entrada es de un tipo que ya no existe.", "This entry is of a type that no longer exists."));
    state.entry = e;
    dirty = null;
    if (!state.type || state.type.name !== e.type) await showType(e.type);
    else frame();
  };
  const showType = async (name) => {
    const next = typeOf(name) || state.types[0] || null;
    if (next !== state.type) Object.assign(state, { type: next, rows: [], more: false, search: "", status: "" });
    frame();
    if (next) await load();
  };
  let routing = Promise.resolve();
  const route = () => {
    routing = routing.then(async () => {
      if (!state.me) return;
      if (location.hash !== here && !(await mayLeave())) { history.replaceState(null, "", here || location.pathname + location.search); return; }
      here = location.hash;
      const [, kind, ref] = here.split("/");
      try {
        if (state.me.types && kind === "types") { state.entry = null; dirty = null; showTypes(); }
        else if (state.me.types && (kind === "new-type" || (kind === "edit-type" && ref))) { state.entry = null; dirty = null; await typeForm(kind === "new-type" ? null : decodeURIComponent(ref)); }
        else if (kind === "entry" && ref) await showEntry(decodeURIComponent(ref));
        else if (kind === "new" && typeOf(ref) && state.me.edit) {
          state.entry = { type: ref, fields: {}, slug: {}, status: "draft" };
          dirty = { fields: new Map(), slugs: new Set() };
          if (!state.type || state.type.name !== ref) await showType(ref);
          else frame();
        } else { state.entry = null; await showType(kind === "type" ? ref : saved.type || ""); }
        if (state.type) keep({ type: state.type.name });
        const h = (state.entry || /type/.test(kind || "")) && document.querySelector(".page h1[tabindex]");
        if (h) h.focus({ preventScroll: true });
        if (state.entry) scrollTo(0, 0);
      } catch (e) {
        say(e.message);
        if (state.me && !document.querySelector(".page")) { state.entry = null; await showType(""); }
      }
    }).catch((e) => say(e.message));
    return routing;
  };
  addEventListener("hashchange", () => { if (location.hash !== here) route(); });
  // Adopting a new entry changes the address without a hashchange.
  const replace = history.replaceState.bind(history);
  history.replaceState = (a, b, url) => { replace(a, b, url); here = location.hash; };

  const start = async () => {
    let me;
    try { me = await send("GET", "/zen/cms/me"); } catch (e) {
      if (!saved.tenant || !(e.status === 403 || e.status === 404)) throw e;
      keep({ tenant: null }); // no longer a member
      me = await send("GET", "/zen/cms/me");
    }
    if (!me.read && !saved.tenant && me.places.length) {
      keep({ tenant: me.places[0].tenantId });
      me = await send("GET", "/zen/cms/me");
    }
    if (!me.read) {
      root.replaceChildren(el("main", { class: "enter" }, el("h1", {}, t("Tu cuenta no puede ver el contenido", "Your account cannot see the content")),
        el("p", {}, t("Pide a quien administra el proyecto el permiso cms:read.", "Ask whoever runs the project for the permission cms:read.")), el("div", { class: "bar" }, button(t("Salir", "Sign out"), leave, "main"))));
      return;
    }
    state.me = me;
    state.types = (await send("GET", "/zen/cms/types")).results;
    await route();
  };
  if (saved.token) start().catch((e) => { if (saved.token) enter(e.message); });
  else enter();
})();
`;
