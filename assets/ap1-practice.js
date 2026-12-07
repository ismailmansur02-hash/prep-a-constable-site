/* AP1 practice (ap1-practice/): ten questions from the app's AP1 bank, one at a time.
   The questions live in the page itself (the list in #ap-static), so the page works and can be read
   without JavaScript. This script turns that list into a quiz. Everything happens in the browser:
   nothing is stored and nothing is sent. */
(function () {
  "use strict";
  var CONFIG = window.PAC_SITE_CONFIG || {};
  var list = document.getElementById("ap-static");
  var mount = document.getElementById("ap-quiz");
  var getBox = document.getElementById("ap-get");
  if (!list || !mount || !getBox) return;

  var MID = 5; // the "get the app" box appears once this many questions are answered

  // ---------------------------------------------------------------- read the questions from the page
  var questions = [];
  var items = list.querySelectorAll(".ap-q");
  for (var i = 0; i < items.length; i++) {
    var li = items[i];
    var opts = [];
    var right = "";
    var optEls = li.querySelectorAll(".ap-options > li");
    for (var j = 0; j < optEls.length; j++) {
      var id = optEls[j].getAttribute("data-option");
      opts.push({ id: id, text: optEls[j].textContent.trim() });
      if (optEls[j].hasAttribute("data-correct")) right = id;
    }
    var scen = li.querySelector(".ap-scenario");
    var expl = li.querySelector(".ap-explain");
    questions.push({
      topic: li.getAttribute("data-topic") || "",
      scenario: scen ? scen.textContent.trim() : "",
      stem: li.querySelector(".ap-stem").textContent.trim(),
      options: opts,
      right: right,
      explanation: expl ? expl.textContent.trim() : ""
    });
  }
  if (!questions.length) return;

  // ---------------------------------------------------------------- small helpers
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "class") n.className = attrs[k];
      else n.setAttribute(k, attrs[k]);
    }
    if (kids) for (var c = 0; c < kids.length; c++) if (kids[c]) n.appendChild(kids[c]);
    return n;
  }
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function bringIntoView(node) {
    var hd = document.querySelector(".site-header");
    var top = node.getBoundingClientRect().top;
    var off = (hd ? hd.getBoundingClientRect().height : 64) + 12;
    if (top < off || top > window.innerHeight * 0.6) {
      window.scrollTo({ top: top + window.pageYOffset - off, behavior: reduced ? "auto" : "smooth" });
    }
  }

  // The store badges link to the listings once the site config switches them on, as elsewhere on the site.
  function storeLinks(box) {
    var apple = CONFIG.appStoreUrl, play = CONFIG.playStoreUrl;
    if (!CONFIG.showStoreButtons || !(apple || play)) return;
    var a = box.querySelector(".badge-apple"), p = box.querySelector(".badge-play");
    function wrap(img, href) {
      if (!img) return;
      var li = img.closest("li");
      if (!href) { if (li) li.remove(); return; }
      var link = el("a", { href: href, rel: "noopener" });
      var target = img.parentNode.tagName === "PICTURE" ? img.parentNode : img;
      target.parentNode.insertBefore(link, target);
      link.appendChild(target);
    }
    wrap(a, apple);
    wrap(p, play);
    var soon = box.querySelector(".ap-soon");
    if (soon) soon.remove();
  }
  storeLinks(getBox);

  // ---------------------------------------------------------------- the quiz
  var state = { at: 0, answers: [] };
  var card = el("div", { class: "ap-card" });
  var midBox = null;
  mount.appendChild(card);
  mount.hidden = false;
  list.hidden = true;
  getBox.hidden = true;

  function progress(n) {
    var bar = el("div", { class: "ap-bar", "aria-hidden": "true" }, [el("span")]);
    bar.firstChild.style.width = Math.round((n / questions.length) * 100) + "%";
    return bar;
  }

  function showQuestion(focus) {
    var q = questions[state.at];
    card.textContent = "";
    var head = el("div", { class: "ap-head" }, [
      el("p", { class: "ap-count", text: "Question " + (state.at + 1) + " of " + questions.length }),
      el("p", { class: "ap-topic", text: q.topic })
    ]);
    card.appendChild(head);
    card.appendChild(progress(state.at));
    if (q.scenario) card.appendChild(el("p", { class: "ap-scenario", text: q.scenario }));
    var stem = el("h3", { class: "ap-stem", id: "ap-stem", tabindex: "-1", text: q.stem });
    card.appendChild(stem);

    var group = el("div", { class: "ap-choices", role: "group", "aria-labelledby": "ap-stem" });
    q.options.forEach(function (o) {
      var b = el("button", { type: "button", class: "ap-choice", "data-option": o.id }, [
        el("span", { class: "ap-letter", "aria-hidden": "true", text: o.id }),
        el("span", { class: "ap-text", text: o.text }),
        el("span", { class: "ap-mark" })
      ]);
      b.setAttribute("aria-label", o.id + ". " + o.text);
      b.addEventListener("click", function () { choose(o.id); });
      group.appendChild(b);
    });
    card.appendChild(group);
    card.appendChild(el("div", { class: "ap-feedback", id: "ap-feedback", role: "status", "aria-live": "polite" }));

    if (focus) {
      bringIntoView(card);
      try { stem.focus({ preventScroll: true }); } catch (e) { stem.focus(); }
    }
  }

  function choose(id) {
    var q = questions[state.at];
    if (state.answers.length > state.at) return; // already answered
    var ok = id === q.right;
    state.answers.push({ chosen: id, ok: ok });

    var buttons = card.querySelectorAll(".ap-choice");
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i], bid = b.getAttribute("data-option"), text = "";
      b.setAttribute("aria-disabled", "true");
      b.classList.add("done");
      if (bid === q.right) { b.classList.add("right"); text = bid === id ? "Your answer: right" : "Right answer"; }
      else if (bid === id) { b.classList.add("wrong"); text = "Your answer"; }
      b.querySelector(".ap-mark").textContent = text;
      if (text) b.setAttribute("aria-label", bid + ". " + b.querySelector(".ap-text").textContent + ". " + text + ".");
    }

    var fb = card.querySelector("#ap-feedback");
    fb.className = "ap-feedback " + (ok ? "ok" : "no");
    var rightText = "";
    q.options.forEach(function (o) { if (o.id === q.right) rightText = o.text; });
    fb.appendChild(el("p", { class: "ap-verdict", text: ok ? "Right." : "Not quite. The answer is " + q.right + "." }));
    if (!ok) fb.appendChild(el("p", { class: "ap-answer", text: rightText }));
    if (q.explanation) fb.appendChild(el("p", { class: "ap-explain", text: q.explanation }));

    card.querySelector(".ap-bar span").style.width = Math.round(((state.at + 1) / questions.length) * 100) + "%";

    var last = state.at === questions.length - 1;
    var next = el("button", { type: "button", class: "try-btn ap-next", text: last ? "See your score" : "Next question" });
    next.addEventListener("click", function () {
      if (midBox) { midBox.remove(); midBox = null; }
      if (last) showScore();
      else { state.at++; showQuestion(true); }
    });
    card.appendChild(el("div", { class: "ap-actions" }, [next]));

    if (state.answers.length === MID && !last) {
      // a plain block inside the quiz section (the end-of-quiz box is the page's one aside)
      midBox = el("div", { class: "ap-get ap-get-mid" });
      midBox.innerHTML = getBox.innerHTML;
      mount.parentNode.insertBefore(midBox, mount.nextSibling);
    }
    try { next.focus({ preventScroll: true }); } catch (e) { next.focus(); }
    bringIntoView(fb);
  }

  function showScore() {
    var right = state.answers.filter(function (a) { return a.ok; }).length;
    card.textContent = "";
    card.classList.add("ap-done");
    var title = el("h3", { class: "ap-score-title", tabindex: "-1" }, [
      el("span", { class: "ap-score", text: right + "/" + questions.length }),
      el("span", { class: "ap-score-words", text: "You got " + right + " of " + questions.length + " right." })
    ]);
    card.appendChild(title);
    card.appendChild(el("p", { class: "ap-score-note", text: "Each question in the app explains its answer the same way, so a wrong answer still teaches you something." }));

    var review = el("ol", { class: "ap-review" });
    questions.forEach(function (q, i) {
      var a = state.answers[i];
      review.appendChild(el("li", { class: a && a.ok ? "ok" : "no" }, [
        el("span", { class: "ap-review-mark", text: a && a.ok ? "Right" : "Wrong" }),
        el("span", { class: "ap-review-q", text: q.topic + ": " + q.stem }),
        a && !a.ok ? el("span", { class: "ap-review-a", text: "Answer " + q.right + ". You chose " + a.chosen + "." }) : null
      ]));
    });
    card.appendChild(el("details", { class: "ap-review-wrap" }, [el("summary", { text: "See each question" }), review]));

    var again = el("button", { type: "button", class: "vd-btn2 ap-again", text: "Start again" });
    again.addEventListener("click", function () {
      state = { at: 0, answers: [] };
      card.classList.remove("ap-done");
      getBox.hidden = true;
      showQuestion(true);
    });
    card.appendChild(el("div", { class: "ap-actions" }, [again]));

    getBox.hidden = false;
    bringIntoView(card);
    try { title.focus({ preventScroll: true }); } catch (e) { title.focus(); }
  }

  showQuestion(false);
})();
