/* Verbal Drills on the website: one free go. The drills, their wording and the marking come from the
   app (assets/verbal-drills-engine.js, window.PACDrills, built from the app's own code). This file is
   the page.

   Speech works as in the app: the recording (MediaRecorder, so Safari and iPhone as well as Chrome,
   Firefox and Android) goes to our web-drill endpoint, which passes it to xAI and returns the text.
   The xAI key never reaches the browser. Cloudflare Turnstile (invisible, loaded only when a go is
   submitted) proves a person is asking. Typing is the fallback when the microphone is refused or the
   upload fails.

   One free go: after one marked attempt, spoken or typed, every drill locks. The lock is a flag in
   localStorage and, on the server, one go per hashed IP address per 30 days. */
(function () {
  "use strict";
  var E = window.PACDrills;
  var CONFIG = window.PAC_SITE_CONFIG || {};
  var root = document.getElementById("vd-app");
  if (!E || !root) return;

  var USED_KEY = "pac.verbalDrills.used";
  var FLAG_DAYS = 30; // as long as the server keeps the address's hash
  var MAX_SECONDS = 60;
  var UPLOAD_TIMEOUT_MS = 35000;
  var PROMPTS = {
    caution: "Give the caution, word for word.",
    "esd-arrest": "Give the arrest wording after a positive roadside breath test, word for word."
  };
  var RECORDING_LINE = "Your recording is sent to our speech provider to be transcribed and is not stored.";
  var drills = E.drills();
  var free = drills.filter(function (d) { return d.free; });

  // ---------------------------------------------------------------- the one-go flag
  // { v: 2, until: <ms> }, kept 30 days. An expired, unreadable or older flag is removed and ignored.
  function usedHere() {
    var raw = null;
    try { raw = window.localStorage.getItem(USED_KEY); } catch (e) { return false; }
    if (!raw) return false;
    var flag = null;
    try { flag = JSON.parse(raw); } catch (e) { flag = null; }
    if (flag && typeof flag.until === "number" && flag.until > Date.now()) return true;
    try { window.localStorage.removeItem(USED_KEY); } catch (e) { /* blocked */ }
    return false;
  }
  function markUsed() {
    try { window.localStorage.setItem(USED_KEY, JSON.stringify({ v: 2, until: Date.now() + FLAG_DAYS * 86400000 })); } catch (e) { /* storage blocked: the server still counts the go */ }
  }
  var used = usedHere();

  // ---------------------------------------------------------------- recording support
  // The endpoint needs a Turnstile pass, so recording is offered only once the site key is configured.
  var serverOn = !!(CONFIG.speechEndpoint && CONFIG.turnstileSiteKey);
  var canRecord = !!(window.MediaRecorder && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function");
  // Chrome, Edge, Firefox and Android record WebM or Ogg (Opus); Safari records MP4 (AAC).
  function recordingType() {
    var options = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
    for (var i = 0; i < options.length; i++) {
      try { if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(options[i])) return options[i]; } catch (e) { /* ignore */ }
    }
    return "";
  }
  // Turn a browser recording (Safari's fragmented MP4/AAC, Chrome's WebM/Opus) into a 16 kHz mono
  // 16-bit WAV, the plain format the app sends and xAI reads reliably. Returns null if it can't.
  var WAV_MAX_BYTES = 1400 * 1024;
  function encodeWav16(samples, rate) {
    var n = samples.length;
    var buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE");
    str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) { var s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
    return buf;
  }
  function toWav16k(blob) {
    var AC = window.AudioContext || window.webkitAudioContext;
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var chosenRate = 16000;
    if (!AC || !OAC || !blob.arrayBuffer) return Promise.resolve(null);
    var ctx;
    try { ctx = new AC(); } catch (e) { return Promise.resolve(null); }
    return blob.arrayBuffer().then(function (ab) {
      return new Promise(function (resolve, reject) {
        var p = ctx.decodeAudioData(ab, resolve, reject);
        if (p && typeof p.then === "function") p.then(resolve, reject);
      });
    }).then(function (audio) {
      // 16 kHz unless that would pass the server's 1.5 MB file limit (about 45 s), then 8 kHz.
      chosenRate = 44 + Math.ceil(audio.duration * 16000) * 2 > WAV_MAX_BYTES ? 8000 : 16000;
      var rate = chosenRate;
      var frames = Math.max(1, Math.ceil(audio.duration * rate));
      var off = new OAC(1, frames, rate);
      var src = off.createBufferSource();
      src.buffer = audio;
      src.connect(off.destination);
      src.start(0);
      return off.startRendering();
    }).then(function (rendered) {
      try { ctx.close(); } catch (e) { /* ignore */ }
      return new Blob([encodeWav16(rendered.getChannelData(0), chosenRate)], { type: "audio/wav" });
    }, function () {
      try { ctx.close(); } catch (e) { /* ignore */ }
      return null;
    });
  }

  function extensionFor(type) {
    type = String(type || "").toLowerCase();
    if (type.indexOf("mp4") >= 0 || type.indexOf("aac") >= 0 || type.indexOf("m4a") >= 0) return "m4a";
    if (type.indexOf("ogg") >= 0) return "ogg";
    if (type.indexOf("wav") >= 0) return "wav";
    return "webm";
  }

  // ---------------------------------------------------------------- Cloudflare Turnstile (invisible)
  var ts = { loading: null, id: null, wait: null };
  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (ts.loading) return ts.loading;
    ts.loading = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.onload = function () { window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile")); };
      s.onerror = function () { ts.loading = null; reject(new Error("turnstile")); };
      document.head.appendChild(s);
    });
    return ts.loading;
  }
  // A fresh token for each go. No site key configured: no token (the endpoint then refuses, and the
  // page falls back as it does for any failure).
  function turnstileToken() {
    if (!CONFIG.turnstileSiteKey) return Promise.resolve("");
    return loadTurnstile().then(function (t) {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () { reject(new Error("turnstile timeout")); }, 20000);
        ts.wait = { resolve: function (tok) { clearTimeout(timer); resolve(tok); }, reject: function (e) { clearTimeout(timer); reject(e); } };
        if (ts.id === null) {
          var box = document.createElement("div");
          box.className = "vd-ts";
          document.body.appendChild(box);
          ts.id = t.render(box, {
            sitekey: CONFIG.turnstileSiteKey,
            action: "verbal-drill",
            execution: "execute",
            appearance: "interaction-only",
            callback: function (tok) { if (ts.wait) ts.wait.resolve(tok); },
            "error-callback": function () { if (ts.wait) ts.wait.reject(new Error("turnstile error")); },
            "expired-callback": function () { /* a new token is asked for each go */ }
          });
        } else {
          try { t.reset(ts.id); } catch (e) { /* first use */ }
        }
        t.execute(ts.id);
      });
    });
  }

  // ---------------------------------------------------------------- the endpoint
  function post(body, isJson) {
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, UPLOAD_TIMEOUT_MS);
    return fetch(CONFIG.speechEndpoint, {
      method: "POST",
      headers: isJson ? { "Content-Type": "application/json" } : undefined,
      body: isJson ? JSON.stringify(body) : body,
      signal: ctrl ? ctrl.signal : undefined,
      credentials: "omit"
    }).then(function (res) {
      clearTimeout(timer);
      return res.json().then(function (j) { return { status: res.status, body: j || {} }; }, function () { return { status: res.status, body: {} }; });
    }, function (e) { clearTimeout(timer); throw e; });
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
  var current = null, ui = {}, busy = false;
  var rec = null, stream = null, chunks = [], recType = "", recTimer = null, tick = null, startedAt = 0;

  function picker() {
    var list = el("ul", { class: "vd-picker", "aria-label": "Drills" });
    drills.forEach(function (d) {
      if (d.free && !used) {
        list.appendChild(el("li", null, [el("button", {
          type: "button", class: "vd-pick", "data-id": d.id, "aria-pressed": "false",
          onclick: function () { open(d.id, true); }
        }, [el("span", { class: "vd-pick-title", text: d.title }), el("span", { class: "vd-pick-sub", text: d.sub }), el("span", { class: "vd-pick-tag", text: "Free go" })])]));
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
    var box = el("section", { class: "vd-get" + (used ? " vd-get-after" : ""), id: "vd-get", "aria-labelledby": "vd-get-h" }, [
      el("h2", { id: "vd-get-h", text: used ? "Liked it? Get the full set of verbal drills in the Prep a Constable app" : "Get the full set in the app" }),
      el("p", { text: used
        ? "The app has the caution, GOWISELY for stop and search and the ESD arrest wording, as many goes as you like, and builds you up to each one in parts, by first letters, by filling the gaps and by putting the words in order."
        : "The app adds GOWISELY for stop and search, as many goes as you like, and builds you up to each drill in parts, by first letters, by filling the gaps and by putting the words in order." })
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
    root.appendChild(el("h2", { class: "vd-label", text: used ? "Drills" : "Choose a drill for your free go" }));
    ui.picker = picker();
    root.appendChild(ui.picker);
    ui.panel = el("div", { class: "vd-panel" });
    root.appendChild(ui.panel);
    ui.get = getTheApp();
    root.appendChild(ui.get);
  }

  function open(id, focus) {
    if (used || busy) return;
    var d = free.filter(function (x) { return x.id === id; })[0] || free[0];
    cancelRecording();
    current = d;
    Array.prototype.forEach.call(root.querySelectorAll(".vd-pick[data-id]"), function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-id") === d.id ? "true" : "false");
    });
    try { if (location.hash !== "#" + d.id) history.replaceState(null, "", "#" + d.id); } catch (e) { /* file:// */ }
    drawPanel();
    if (focus) ui.title.focus();
  }

  function drawPanel() {
    var d = current;
    ui.panel.textContent = "";
    ui.title = el("h2", { class: "vd-title", id: "vd-title", tabindex: "-1", text: d.title });
    ui.speech = el("div", { class: "vd-speech" });
    ui.text = el("textarea", { id: "vd-text", rows: "4", autocomplete: "off", autocapitalize: "sentences", spellcheck: "false",
      onkeydown: function (e) { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitTyped(); } } });
    ui.check = el("button", { type: "button", class: "try-btn", onclick: submitTyped, text: "Check my answer" });
    ui.typeBox = el("div", { class: "vd-type" }, [el("label", { for: "vd-text", text: "Type it" }), ui.text, ui.check]);
    ui.status = el("p", { class: "vd-status", id: "vd-status", role: "status", "aria-live": "polite" });
    ui.result = el("section", { class: "vd-result", id: "vd-result", hidden: true, "aria-labelledby": "vd-result-h" });
    ui.answerArea = el("div", { class: "vd-answer-area" }, [ui.speech, ui.typeBox]);
    ui.panel.appendChild(el("article", { class: "vd-card", "aria-labelledby": "vd-title" }, [
      el("header", { class: "vd-head" }, [ui.title, el("p", { class: "vd-sub", text: d.sub })]),
      el("p", { class: "vd-prompt", text: PROMPTS[d.id] || "Say it word for word." }),
      el("p", { class: "vd-once", text: "You get one free go, spoken or typed." }),
      ui.answerArea,
      ui.status,
      ui.result,
      d.note ? el("p", { class: "vd-note" }, [el("strong", { text: "Note. " }), d.note]) : null
    ]));
    drawSpeech(null);
  }

  function say(msg) { if (ui.status) ui.status.textContent = msg || ""; }

  // ---------------------------------------------------------------- recording
  // why: null (offer the microphone), "denied", "failed" or "unsupported" (typing only, with a reason)
  function drawSpeech(why) {
    var box = ui.speech;
    box.textContent = "";
    if (!why && !serverOn) why = "off";
    if (!why && !canRecord) why = "unsupported";
    if (!why) {
      ui.mic = el("button", { type: "button", class: "vd-mic", "aria-pressed": "false", onclick: toggleRecording }, [svg(MIC), el("span", { class: "vd-mic-label", text: "Record your answer" })]);
      ui.timer = el("p", { class: "vd-live", "aria-live": "off" });
      box.appendChild(el("p", { class: "vd-mic-note", text: RECORDING_LINE }));
      box.appendChild(el("div", { class: "vd-mic-row" }, [ui.mic]));
      box.appendChild(ui.timer);
      ui.typeBox.hidden = true;
      box.appendChild(el("p", { class: "vd-or" }, [el("button", { type: "button", class: "vd-link", text: "Type it instead", onclick: function () {
        if (busy) return; ui.typeBox.hidden = false; ui.text.focus();
      } })]));
      return;
    }
    ui.mic = null;
    ui.typeBox.hidden = false;
    var msg = why === "denied" ? "The microphone is blocked for this site, so type it instead. You can allow it in this site's settings."
      : why === "failed" ? "Your recording didn't go through, so type it instead. Nothing has been used up."
        : why === "busy" ? "Recordings are busy right now, so type it instead. It's marked the same way, and nothing has been used up."
        : why === "off" ? "Recording isn't switched on here yet, so type it instead. It's marked the same way."
          : "This browser can't record here, so type it instead. It's marked the same way.";
    box.appendChild(el("p", { class: "vd-why", text: msg }));
  }

  function toggleRecording() { if (rec) stopRecording(); else startRecording(); }

  function startRecording() {
    if (busy || used) return;
    say("");
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(function (s) {
      stream = s;
      recType = recordingType();
      var opts = { audioBitsPerSecond: 64000 };
      if (recType) opts.mimeType = recType;
      try { rec = new MediaRecorder(stream, opts); } catch (e) { try { rec = new MediaRecorder(stream); } catch (e2) { endStream(); drawSpeech("unsupported"); return; } }
      chunks = [];
      rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) chunks.push(ev.data); };
      rec.onstop = onRecorded;
      rec.start(1000);
      startedAt = Date.now();
      setMic(true);
      say("Recording. Say it, then tap Stop.");
      // about a minute at most
      recTimer = setTimeout(function () { if (rec && rec.state === "recording") { say("That's the one-minute limit."); stopRecording(); } }, MAX_SECONDS * 1000);
      tick = setInterval(showTime, 500); showTime();
    }, function (err) {
      var name = err && err.name;
      drawSpeech(name === "NotAllowedError" || name === "SecurityError" ? "denied" : "unsupported");
      say(name === "NotAllowedError" || name === "SecurityError" ? "The microphone was blocked, so type it instead." : "");
      ui.text.focus();
    });
  }

  function showTime() {
    if (!ui.timer) return;
    var s = Math.min(MAX_SECONDS, Math.floor((Date.now() - startedAt) / 1000));
    ui.timer.textContent = "0:" + (s < 10 ? "0" : "") + s + " of 1:00";
  }

  function stopRecording() {
    clearTimeout(recTimer); clearInterval(tick);
    if (rec && rec.state !== "inactive") { try { rec.stop(); } catch (e) { onRecorded(); } }
  }

  function cancelRecording() {
    clearTimeout(recTimer); clearInterval(tick);
    if (rec) { rec.onstop = null; try { if (rec.state !== "inactive") rec.stop(); } catch (e) { /* gone */ } }
    rec = null; chunks = []; endStream();
  }

  function endStream() {
    if (stream) { stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* gone */ } }); }
    stream = null;
  }

  function setMic(on) {
    if (!ui.mic) return;
    ui.mic.setAttribute("aria-pressed", on ? "true" : "false");
    ui.mic.classList.toggle("on", on);
    ui.mic.innerHTML = "";
    ui.mic.appendChild(svg(on ? STOP : MIC));
    ui.mic.appendChild(el("span", { class: "vd-mic-label", text: on ? "Stop" : "Record your answer" }));
    if (!on && ui.timer) ui.timer.textContent = "";
  }

  function onRecorded() {
    var type = (rec && rec.mimeType) || recType || "audio/webm";
    var blob = new Blob(chunks, { type: type.split(";")[0] });
    rec = null; chunks = []; endStream(); setMic(false);
    if (blob.size < 1000) { say("We didn't catch anything. Try again, or type it instead."); return; }
    // Send a plain 16 kHz WAV (as the app does) rather than the browser's own container.
    setBusy(true, "Marking your recording…");
    toWav16k(blob).then(function (wav) { upload(wav && wav.size >= 1000 ? wav : blob); }, function () { upload(blob); });
  }

  function setBusy(on, msg) {
    busy = on;
    if (ui.mic) ui.mic.disabled = on;
    if (ui.check) ui.check.disabled = on;
    if (ui.text) ui.text.disabled = on;
    say(msg || "");
  }

  function upload(blob) {
    var d = current;
    setBusy(true, "Marking your recording…");
    turnstileToken().then(function (token) {
      var form = new FormData();
      form.append("drill", d.id);
      form.append("token", token);
      form.append("audio", blob, "drill." + extensionFor(blob.type));
      return post(form, false);
    }).then(function (r) {
      setBusy(false);
      if (r.status === 200 && r.body && typeof r.body.text === "string" && r.body.text.trim()) { finish(r.body.text, true); return; }
      if (r.status === 429 && r.body && r.body.error === "used") { lockNow(true); return; }
      if (r.status === 422) { say("We didn't catch any words. Try again, or type it instead."); return; }
      // another recording from here is still being transcribed, or today's recordings have run out
      if (r.body && r.body.error === "busy") { uploadFailed("busy"); return; }
      uploadFailed();
    }, function () { setBusy(false); uploadFailed(); });
  }

  function uploadFailed(why) {
    drawSpeech(why || "failed");
    say(why === "busy" ? "Recordings are busy right now, so type it instead." : "Your recording didn't go through, so type it instead.");
    ui.text.focus();
  }

  // ---------------------------------------------------------------- typed go
  function submitTyped() {
    if (busy || used) return;
    var text = ui.text.value;
    if (!String(text || "").trim()) { say("Type the wording first."); ui.text.focus(); return; }
    if (!serverOn) { finish(text, false); return; }
    // the server counts a typed go too, so clearing the browser does not give another
    setBusy(true, "Checking…");
    turnstileToken().then(function (token) { return post({ action: "typed", token: token }, true); }).then(function (r) {
      setBusy(false);
      if (r.status === 429 && r.body && r.body.error === "used") { lockNow(true); return; }
      finish(text, false);
    }, function () {
      // the server could not be asked: the go still counts on this device
      setBusy(false); finish(text, false);
    });
  }

  // ---------------------------------------------------------------- marking, then the lock
  function finish(text, spoken) {
    var r = E.mark(current.id, text);
    if (!r) return;
    markUsed();
    used = true;
    cancelRecording();
    ui.answerArea.remove();
    var once = ui.panel.querySelector(".vd-once");
    if (once) once.remove();
    say("");
    drawResult(r, spoken);
    relock();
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
    box.appendChild(el("p", { class: "vd-said" }, [el("strong", { text: spoken ? "What we heard: " : "What you typed: " }), "“" + r.said + "”"]));
    var answer = el("blockquote", { class: "vd-answer", id: "vd-answer", hidden: true }, [el("p", { text: d.display })]);
    var show = el("button", { type: "button", class: "vd-btn2", "aria-expanded": "false", "aria-controls": "vd-answer", text: "Show answer", onclick: function () {
      var open = answer.hidden; answer.hidden = !open; show.setAttribute("aria-expanded", open ? "true" : "false"); show.textContent = open ? "Hide answer" : "Show answer";
    } });
    box.appendChild(el("div", { class: "vd-actions" }, [show]));
    box.appendChild(answer);
    box.hidden = false;
    h.focus();
  }

  // Every drill locked, and the prompt to get the app.
  function relock() {
    var label = root.querySelector(".vd-label");
    if (label) label.textContent = "Drills";
    var fresh = picker();
    ui.picker.replaceWith(fresh); ui.picker = fresh;
    var get = getTheApp();
    ui.get.replaceWith(get); ui.get = get;
  }

  // Locked before (or instead of) a go: on a later visit, or when the server says this address has had its go.
  function lockNow(fromServer) {
    markUsed();
    used = true;
    cancelRecording();
    ui.panel.textContent = "";
    ui.panel.appendChild(el("p", { class: "vd-had", tabindex: "-1", id: "vd-had", text: fromServer
      ? "You've already had your free go from this connection. The full set of drills is in the app."
      : "You've had your free go. The full set of drills is in the app." }));
    relock();
    var had = document.getElementById("vd-had");
    if (had && fromServer) had.focus();
  }

  // ---------------------------------------------------------------- start
  build();
  if (used) { lockNow(false); return; }
  var start = (location.hash || "").slice(1);
  open(free.some(function (d) { return d.id === start; }) ? start : free[0].id, false);
  window.addEventListener("hashchange", function () {
    var id = (location.hash || "").slice(1);
    if (!used && free.some(function (d) { return d.id === id; }) && (!current || current.id !== id)) open(id, true);
  });
})();
