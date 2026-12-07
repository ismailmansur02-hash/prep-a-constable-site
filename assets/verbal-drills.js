/* Verbal Drills on the website. The drills, their wording and the marking come from the app
   (assets/verbal-drills-engine.js, window.PACDrills, built from the app's own code). This file is the page.

   Privacy: nothing leaves the browser. The microphone is offered only where the browser can turn speech
   into text ON THE DEVICE (SpeechRecognition with processLocally); everywhere else the answer is typed.
   Scores are kept in localStorage only if the visitor ticks "Remember my scores on this device". */
(function () {
  "use strict";
  var E = window.PACDrills;
  var CONFIG = window.PAC_SITE_CONFIG || {};
  var root = document.getElementById("vd-app");
  if (!E || !root) return;

  var KEY = "pac.verbalDrills.v1";
  var PROMPTS = {
    caution: "Give the caution, word for word.",
    "esd-arrest": "Give the arrest wording after a positive roadside breath test, word for word."
  };
  var drills = E.drills();
  var free = drills.filter(function (d) { return d.free; });
  var steps = E.MEMORY_STEPS.length;

  // ---------------------------------------------------------------- saved progress (opt-in)
  var progress = {}; // { id: { best, attempts, step } } for this visit; saved only when remembered
  var remember = false;
  function load() {
    try {
      var raw = window.localStorage.getItem(KEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (data && data.v === 1 && data.drills && typeof data.drills === "object") {
        remember = true;
        free.forEach(function (d) {
          var p = data.drills[d.id];
          if (p && typeof p === "object") progress[d.id] = {
            best: clampInt(p.best, 0, 100), attempts: clampInt(p.attempts, 0, 100000), step: clampInt(p.step, 0, steps - 1)
          };
        });
      }
    } catch (e) { /* storage blocked or damaged: start fresh */ }
  }
  function save() {
    try {
      if (remember) window.localStorage.setItem(KEY, JSON.stringify({ v: 1, drills: progress }));
      else window.localStorage.removeItem(KEY);
    } catch (e) { /* storage blocked: progress lasts for this visit */ }
  }
  function clampInt(x, lo, hi) { x = Math.round(Number(x)); return isFinite(x) ? Math.min(hi, Math.max(lo, x)) : lo; }
  function prog(id) { return progress[id] || (progress[id] = { best: 0, attempts: 0, step: 0 }); }

  // ---------------------------------------------------------------- speech, on the device only
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  // "maybe": the browser has the on-device option; whether its speech pack is ready is asked only when
  // the visitor taps the microphone, never on page load (some automated browsers crash on that call).
  var speech = !SR || typeof SR.available !== "function" ? { state: "none", why: SR ? "nolocal" : "nosr" } : { state: "maybe" };
  function checkSpeech() {
    if (!SR) return Promise.resolve({ state: "none", why: "nosr" });
    if (typeof SR.available !== "function") return Promise.resolve({ state: "none", why: "nolocal" });
    var ask;
    try { ask = SR.available({ langs: ["en-GB"], processLocally: true }); } catch (e) { return Promise.resolve({ state: "none", why: "nolocal" }); }
    return Promise.resolve(ask).then(function (s) {
      if (s === "available" || s === "downloadable" || s === "downloading") return { state: s };
      return { state: "none", why: "nolocal" };
    }, function () { return { state: "none", why: "nolocal" }; });
  }

  // ---------------------------------------------------------------- small DOM helpers
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === "text") n.textContent = v;
      else if (k === "class") n.className = v;
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach(function (c) { if (c != null) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  function sr(text) { return el("span", { class: "sr", text: text }); }
  var MIC = '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var STOP = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>';
  var LOCK = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><rect x="5" y="10.5" width="14" height="10" rx="2" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  function svg(html) { var s = el("span", { class: "vd-ico" }); s.innerHTML = html; return s; }

  // ---------------------------------------------------------------- the page
  var current = null;   // the drill being practised
  var ui = {};          // elements of the open drill
  var rec = null, listening = false, stopping = false, heardFinal = "", listenTimer = null;

  function picker() {
    var list = el("ul", { class: "vd-picker", "aria-label": "Drills" });
    drills.forEach(function (d) {
      if (d.free) {
        list.appendChild(el("li", null, [el("button", {
          type: "button", class: "vd-pick", "data-id": d.id, "aria-pressed": "false",
          onclick: function () { open(d.id, true); }
        }, [el("span", { class: "vd-pick-title", text: d.title }), el("span", { class: "vd-pick-sub", text: d.sub }), el("span", { class: "vd-pick-tag", text: "Free" })])]));
      } else {
        list.appendChild(el("li", null, [el("a", { class: "vd-pick vd-locked", href: "#vd-get" }, [
          el("span", { class: "vd-pick-title" }, [svg(LOCK), " ", d.title]),
          el("span", { class: "vd-pick-sub", text: d.sub }),
          el("span", { class: "vd-pick-tag", text: "In the app" })
        ])]));
      }
    });
    return list;
  }

  function getTheApp() {
    var box = el("section", { class: "vd-get", id: "vd-get", "aria-labelledby": "vd-get-h" }, [
      el("h2", { id: "vd-get-h", text: "Get the full set in the app" }),
      el("p", { text: "The app adds GOWISELY for stop and search, and builds you up to each drill in parts, by first letters, by filling the gaps and by putting the words in order." })
    ]);
    var apple = CONFIG.appStoreUrl, play = CONFIG.playStoreUrl;
    if (CONFIG.showStoreButtons && (apple || play)) {
      var badges = el("ul", { class: "get-badges vd-badges" });
      if (apple) badges.appendChild(el("li", null, [el("a", { href: apple, rel: "noopener" }, [el("img", { class: "badge-apple", src: "../assets/badges/app-store-wide.svg", alt: "Download on the App Store", width: "134", height: "40" })])]));
      if (play) badges.appendChild(el("li", null, [el("a", { href: play, rel: "noopener" }, [el("img", { class: "badge-play", src: "../assets/badges/google-play-badge.png", alt: "Get it on Google Play", width: "564", height: "168" })])]));
      box.appendChild(badges);
    } else {
      box.appendChild(el("p", { class: "vd-soon", text: "Coming soon to iPhone and Android." }));
    }
    box.appendChild(el("p", null, [el("a", { href: "../#features", text: "See what's in the app" })]));
    return box;
  }

  function build() {
    root.textContent = "";
    root.appendChild(el("h2", { class: "vd-label", text: "Choose a drill" }));
    root.appendChild(picker());
    ui.panel = el("div", { class: "vd-panel" });
    root.appendChild(ui.panel);
    root.appendChild(getTheApp());
    root.hidden = false;
  }

  function open(id, focus) {
    var d = free.filter(function (x) { return x.id === id; })[0] || free[0];
    stopListening(true);
    current = d;
    Array.prototype.forEach.call(root.querySelectorAll(".vd-pick[data-id]"), function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-id") === d.id ? "true" : "false");
    });
    try { if (location.hash !== "#" + d.id) history.replaceState(null, "", "#" + d.id); } catch (e) { /* file:// */ }
    drawPanel();
    if (focus) ui.title.focus();
  }

  function drawPanel() {
    var d = current, p = prog(d.id);
    ui.panel.textContent = "";
    ui.title = el("h2", { class: "vd-title", id: "vd-title", tabindex: "-1", text: d.title });
    ui.memory = el("input", { type: "checkbox", id: "vd-mem", onchange: function () { drawWording(false); } });
    ui.wording = el("div", { class: "vd-wording", id: "vd-wording", hidden: true });
    ui.stepLine = el("p", { class: "vd-step", hidden: true });
    ui.speech = el("div", { class: "vd-speech" });
    ui.text = el("textarea", { id: "vd-text", rows: "4", autocomplete: "off", autocapitalize: "sentences", spellcheck: "false",
      onkeydown: function (e) { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); check(ui.text.value, false); } } });
    ui.typeBox = el("div", { class: "vd-type" }, [
      el("label", { for: "vd-text", text: "Type it" }),
      ui.text,
      el("button", { type: "button", class: "try-btn", onclick: function () { check(ui.text.value, false); }, text: "Check my answer" })
    ]);
    ui.result = el("section", { class: "vd-result", id: "vd-result", hidden: true, "aria-labelledby": "vd-result-h" });
    ui.best = el("span", { class: "vd-best" });
    ui.remember = el("input", { type: "checkbox", id: "vd-remember", onchange: function () { remember = ui.remember.checked; save(); drawBest(); } });
    ui.remember.checked = remember;

    var card = el("article", { class: "vd-card", "aria-labelledby": "vd-title" }, [
      el("header", { class: "vd-head" }, [ui.title, el("p", { class: "vd-sub", text: d.sub })]),
      el("p", { class: "vd-prompt", text: PROMPTS[d.id] || "Say it word for word." }),
      el("div", { class: "vd-switch" }, [ui.memory, el("label", { for: "vd-mem" }, [el("strong", { text: "Memory mode" }), " shows the wording and hides more of it each attempt"])]),
      ui.wording, ui.stepLine,
      ui.speech, ui.typeBox,
      el("p", { class: "vd-status", id: "vd-status", role: "status", "aria-live": "polite" }),
      ui.result,
      el("div", { class: "vd-save" }, [el("div", { class: "vd-switch" }, [ui.remember, el("label", { for: "vd-remember", text: "Remember my scores on this device" })]), ui.best]),
      d.note ? el("p", { class: "vd-note" }, [el("strong", { text: "Note. " }), d.note]) : null
    ]);
    ui.status = card.querySelector("#vd-status");
    ui.panel.appendChild(card);
    drawSpeech();
    drawWording(false);
    drawBest();
  }

  function say(msg) { ui.status.textContent = msg || ""; }

  // ---------------------------------------------------------------- memory mode
  function drawWording(animate) {
    var d = current, p = prog(d.id), on = ui.memory.checked;
    ui.wording.hidden = !on;
    ui.stepLine.hidden = !on;
    if (!on) return;
    var hidden = E.hiddenAt(d.id, p.step), before = animate && p.step > 0 ? E.hiddenAt(d.id, p.step - 1) : hidden;
    ui.wording.textContent = "";
    ui.wording.setAttribute("aria-label", "The wording, " + hidden.length + " of " + d.words.length + " words hidden");
    var fresh = [];
    d.words.forEach(function (w, i) {
      var isHidden = hidden.indexOf(i) >= 0;
      var span = el("span", { class: "w" });
      if (isHidden) {
        span.appendChild(sr("blank"));
        span.appendChild(el("span", { "aria-hidden": "true", text: w }));
        if (before.indexOf(i) >= 0) span.className = "w gone"; else fresh.push(span);
      } else span.textContent = w;
      ui.wording.appendChild(span);
      ui.wording.appendChild(document.createTextNode(" "));
    });
    // the words this attempt hides fade out
    if (fresh.length) requestAnimationFrame(function () { requestAnimationFrame(function () { fresh.forEach(function (s) { s.className = "w gone"; }); }); });
    ui.stepLine.textContent = "";
    ui.stepLine.appendChild(document.createTextNode("Step " + (p.step + 1) + " of " + steps + " · " + hidden.length + " of " + d.words.length + " words hidden "));
    ui.stepLine.appendChild(el("button", { type: "button", class: "vd-link", text: "Start again", onclick: function () {
      p.step = 0; save(); drawWording(false); say("Memory mode is back to the first step: every word is shown.");
    } }));
  }

  // ---------------------------------------------------------------- the microphone
  function drawSpeech() {
    var box = ui.speech;
    box.textContent = "";
    if (speech.state === "available" || speech.state === "maybe") {
      ui.mic = el("button", { type: "button", class: "vd-mic", "aria-pressed": "false", onclick: toggleListening }, [svg(MIC), el("span", { class: "vd-mic-label", text: "Speak it" })]);
      ui.live = el("p", { class: "vd-live", "aria-live": "polite" });
      box.appendChild(el("div", { class: "vd-mic-row" }, [ui.mic]));
      box.appendChild(el("p", { class: "vd-mic-note", text: "Your browser turns your speech into text on this device. Nothing you say is recorded, kept or sent anywhere." }));
      box.appendChild(ui.live);
      ui.typeBox.hidden = true;
      box.appendChild(el("p", { class: "vd-or" }, [el("button", { type: "button", class: "vd-link", text: "Type it instead", onclick: function () {
        ui.typeBox.hidden = false; ui.text.focus();
      } })]));
    } else if (speech.state === "downloadable" || speech.state === "downloading") {
      ui.typeBox.hidden = false;
      var dl = el("button", { type: "button", class: "vd-btn2", text: speech.state === "downloading" ? "Getting the speech pack…" : "Turn on speaking", disabled: speech.state === "downloading" || null, onclick: function () { install(dl); } });
      box.appendChild(el("div", { class: "vd-pack" }, [
        el("p", { text: "To speak your answer, your browser first downloads its English speech pack, once. After that it turns speech into text on this device, and nothing you say is sent anywhere." }), dl
      ]));
    } else if (speech.state === "none") {
      ui.typeBox.hidden = false;
      box.appendChild(el("p", { class: "vd-why", text: speech.why === "denied"
        ? "The microphone is blocked for this site, so type it instead. You can allow it in your browser's site settings."
        : "Speaking here needs a browser that turns speech into text on your own device, and this one doesn't, so type it instead. It's marked the same way. The app lets you say it out loud." }));
    }
  }

  function install(btn) {
    btn.disabled = true; btn.textContent = "Getting the speech pack…";
    var done = function (ok) {
      if (ok) { speech = { state: "available" }; drawSpeech(); say("Speaking is on. Tap Speak it when you're ready."); if (ui.mic) ui.mic.focus(); }
      else { speech = { state: "none", why: "nolocal" }; drawSpeech(); say("The speech pack couldn't be downloaded, so type it instead."); }
    };
    try { Promise.resolve(SR.install({ langs: ["en-GB"], processLocally: true })).then(done, function () { done(false); }); }
    catch (e) { done(false); }
  }

  function toggleListening() {
    if (listening) { stopListening(false); return; }
    if (speech.state === "available") { startListening(); return; }
    ui.mic.disabled = true;
    say("Checking your browser can do this on your device\u2026");
    checkSpeech().then(function (s) {
      speech = s;
      if (s.state === "available") { say(""); drawSpeech(); if (ui.mic) ui.mic.focus(); startListening(); return; }
      drawSpeech();
      say(s.state === "none" ? "Your browser can't turn speech into text on this device, so type it instead." : "");
      if (s.state === "none" && ui.text) ui.text.focus();
    });
  }

  function startListening() {
    if (!SR) return;
    var r;
    try { r = new SR(); } catch (e) { speech = { state: "none", why: "nolocal" }; drawSpeech(); return; }
    // on the device only: a browser without the setting is not used
    if (!("processLocally" in r)) { speech = { state: "none", why: "nolocal" }; drawSpeech(); return; }
    r.processLocally = true;
    r.lang = "en-GB";
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;
    heardFinal = ""; stopping = false; rec = r;
    r.onresult = function (ev) {
      var interim = "";
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        var t = ev.results[i][0] ? ev.results[i][0].transcript : "";
        if (ev.results[i].isFinal) heardFinal = (heardFinal + " " + t).replace(/\s+/g, " ").trim();
        else interim += t;
      }
      var shown = (heardFinal + " " + interim).trim();
      ui.live.textContent = shown ? "Hearing you: “…" + shown.split(" ").slice(-12).join(" ") + "”" : "";
    };
    r.onerror = function (ev) {
      var e = ev && ev.error;
      if (e === "no-speech" || e === "aborted") return;
      listening = false; stopping = true;
      if (e === "not-allowed" || e === "service-not-allowed") speech = { state: "none", why: "denied" };
      else speech = { state: "none", why: "nolocal" };
      drawSpeech(); say(e === "not-allowed" || e === "service-not-allowed" ? "The microphone was blocked, so type it instead." : "Speaking isn't available here just now, so type it instead.");
      if (ui.text) ui.text.focus();
    };
    r.onend = function () {
      if (rec !== r) return;
      if (listening && !stopping) { try { r.start(); return; } catch (e) { /* fall through and mark */ } }
      listening = false; rec = null; clearTimeout(listenTimer);
      setMic(false);
      if (stopping && speech.state === "available") {
        if (heardFinal) check(heardFinal, true);
        else say("We didn't catch any speech. Try again, or type it instead.");
      }
    };
    try { r.start(); } catch (e) { speech = { state: "none", why: "nolocal" }; drawSpeech(); return; }
    listening = true; setMic(true);
    hideResult();
    say("Listening. Say it, then tap Stop and mark.");
    // a forgotten microphone stops itself after two minutes
    listenTimer = setTimeout(function () { if (listening) stopListening(false); }, 120000);
  }

  function stopListening(abandon) {
    if (!rec) return;
    stopping = true;
    if (abandon) { var r = rec; rec = null; listening = false; try { r.abort(); } catch (e) { /* gone */ } setMic(false); return; }
    listening = false;
    try { rec.stop(); } catch (e) { /* already stopped */ }
  }

  function setMic(on) {
    if (!ui.mic) return;
    ui.mic.setAttribute("aria-pressed", on ? "true" : "false");
    ui.mic.classList.toggle("on", on);
    ui.mic.innerHTML = "";
    ui.mic.appendChild(svg(on ? STOP : MIC));
    ui.mic.appendChild(el("span", { class: "vd-mic-label", text: on ? "Stop and mark" : "Speak it" }));
    if (!on && ui.live) ui.live.textContent = "";
  }

  // ---------------------------------------------------------------- marking and the result
  function check(text, spoken) {
    var d = current;
    if (!String(text || "").trim()) { say("Type the wording first, or use the microphone."); ui.text.focus(); return; }
    var r = E.mark(d.id, text);
    var p = prog(d.id);
    p.attempts += 1;
    p.best = Math.max(p.best, r.pct);
    if (ui.memory.checked && p.step < steps - 1) p.step += 1;
    save();
    drawResult(r, spoken);
    drawBest();
    say("");
  }

  function drawResult(r, spoken) {
    var box = ui.result, d = current;
    box.textContent = "";
    box.className = "vd-result " + (r.passed ? "pass" : "fail");
    var h = el("h3", { id: "vd-result-h", tabindex: "-1" }, [el("span", { class: "vd-pct", text: r.pct + "%" }), " ", el("span", { class: "vd-verdict", text: r.verdict })]);
    box.appendChild(h);
    var marked = el("p", { class: "vd-marked", "aria-label": "Your answer marked against the wording" });
    r.tokens.forEach(function (t) {
      var s = el("span", { class: "t t-" + t.state }, [t.word]);
      if (t.state === "missed") s.appendChild(sr(" (missed)"));
      if (t.state === "close") s.appendChild(sr(" (close enough)"));
      if (t.state === "wrong") s.appendChild(el("span", { class: "t-said" }, [sr(" you said "), document.createTextNode(t.heard)]));
      marked.appendChild(s); marked.appendChild(document.createTextNode(" "));
    });
    box.appendChild(marked);
    box.appendChild(el("p", { class: "vd-key", "aria-hidden": "true" }, [
      el("span", { class: "t t-missed", text: "missed" }), " ", el("span", { class: "t t-wrong", text: "wrong word" }), " ", el("span", { class: "t t-close", text: "close enough" })
    ]));
    if (r.missed.length) box.appendChild(el("p", { class: "vd-missed" }, [el("strong", { text: r.passed ? "Still missed: " : "Missed: " }), r.missed.join(", ")]));
    box.appendChild(el("p", { class: "vd-said" }, [el("strong", { text: spoken ? "What your browser heard: " : "What you typed: " }), "“" + r.said + "”"]));
    var answer = el("blockquote", { class: "vd-answer", id: "vd-answer", hidden: true }, [el("p", { text: d.display })]);
    var show = el("button", { type: "button", class: "vd-btn2", "aria-expanded": "false", "aria-controls": "vd-answer", text: "Show answer", onclick: function () {
      var open = answer.hidden; answer.hidden = !open; show.setAttribute("aria-expanded", open ? "true" : "false"); show.textContent = open ? "Hide answer" : "Show answer";
    } });
    box.appendChild(el("div", { class: "vd-actions" }, [
      el("button", { type: "button", class: "try-btn", text: "Try again", onclick: tryAgain }), show
    ]));
    box.appendChild(answer);
    box.hidden = false;
    h.focus();
  }

  function hideResult() { ui.result.hidden = true; }

  function tryAgain() {
    hideResult();
    ui.text.value = "";
    drawWording(true);
    say(ui.memory.checked ? "More of the wording is hidden this time." : "");
    if (speech.state === "available" && ui.mic && ui.typeBox.hidden) ui.mic.focus(); else ui.text.focus();
  }

  function drawBest() {
    var p = prog(current.id);
    ui.best.textContent = p.attempts ? ("Best " + p.best + "% · " + p.attempts + (p.attempts === 1 ? " attempt" : " attempts") + (remember ? "" : " this visit")) : "";
  }

  // ---------------------------------------------------------------- start
  load();
  build();
  var start = (location.hash || "").slice(1);
  open(free.some(function (d) { return d.id === start; }) ? start : free[0].id, false);
  window.addEventListener("hashchange", function () {
    var id = (location.hash || "").slice(1);
    if (free.some(function (d) { return d.id === id; }) && (!current || current.id !== id)) open(id, true);
  });
})();
