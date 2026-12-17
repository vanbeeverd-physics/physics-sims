/* WebAssign-style homework engine for Foundations of Physics (ACP).
   One shared file. Each assignment page loads it and calls WA.run({...}) with its own problems.
   Results go to the class Google Sheet in the same format as the other sims. */
(function () {
  "use strict";
  const SHEET_URL = "https://script.google.com/macros/s/AKfycbzdmTC1KKC1ozIOxuRas_ZuYNra6fHQxOHeehxPedPQa2nddXRzDYwGOThDQCJE9vw/exec";
  const PREVIEW = !!window.WA_PREVIEW || /[?&]preview\b/i.test(location.search);
  const REPORT_URL = PREVIEW ? "" : SHEET_URL;
  const ID_RULE = /^\d{5,10}$/;
  const IDLE_SEC = 60;

  /* ---------- small helpers ---------- */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = s => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const pad = n => String(n).padStart(2, "0");
  const clock = s => Math.floor(s / 60) + ":" + pad(s % 60);
  const stamp = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  function hash(str) { let h = 2166136261 >>> 0; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rngFrom(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function makeR(seed) {
    const r = rngFrom(seed);
    const R = { r, pick: a => a[Math.floor(r() * a.length)], int: (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)),
      shuffle: a => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; } };
    R.pickN = (a, n) => R.shuffle(a).slice(0, n);
    return R;
  }
  /* Number shown to students: commas for big numbers, up to 4 significant figures, a real minus sign. */
  function fmt(x, n = 4) {
    if (!isFinite(x)) return String(x);
    if (x === 0) return "0";
    const v = Number(x.toPrecision(n)), a = Math.abs(v);
    const s = a >= 1000 ? a.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(a);
    return (v < 0 ? "−" : "") + s;
  }
  /* Number rounded to n significant figures, keeping trailing zeros (8.0, 0.040); commas for big numbers. */
  function sig(x, n = 2) {
    if (!isFinite(x)) return String(x);
    if (x === 0) return n > 1 ? "0." + "0".repeat(n - 1) : "0";
    let s = Math.abs(x).toPrecision(n);
    if (/e/.test(s)) s = Number(s).toLocaleString("en-US", { maximumFractionDigits: 20 });
    else if (Math.abs(x) >= 1000) { const [a, b] = s.split("."); s = Number(a).toLocaleString("en-US") + (b ? "." + b : ""); }
    return (x < 0 ? "−" : "") + s;
  }
  const roundSF = (x, n) => x === 0 ? 0 : Number(x.toPrecision(n));
  /* Accept 250, 250 N·s, -37.5, −37.5, 1,200, 1.2e3, 1.2 x 10^3. NaN if there is no number. */
  function parseNum(raw) {
    let s = String(raw).trim().replace(/[−–—]/g, "-").replace(/,(?=\d{3}(\D|$))/g, "").replace(/\s*[x×*]\s*10\s*\^?\s*\(?\s*(-?\d+)\)?/i, "e$1");
    const m = s.match(/^[-+]?\s*(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i);
    return m ? parseFloat(m[0].replace(/\s+/g, "")) : NaN;
  }
  const words = s => (String(s).trim().match(/[A-Za-z0-9’'-]+/g) || []).length;

  window.WA = { fmt, sig, run };

  function run(cfg) {
    const TOL = cfg.tol || 0.02, TRIES = cfg.tries || 5, SF = cfg.sf || 2, KEY = cfg.key, ASSIGNMENT = cfg.assignment;
    const near = (v, t) => t === 0 ? Math.abs(v) < 1e-9 : Math.abs(v - t) <= TOL * Math.abs(t);
    const maxTries = pt => pt.type === "short" ? Infinity : pt.type === "mc" ? (pt.tries || Math.max(1, pt.choices.length - 2)) : (pt.tries || TRIES);
    const root = document.getElementById(cfg.mount || "wa");
    document.title = cfg.title;

    /* ---------- build each student's own version ---------- */
    function genProblem(p, seedText) {
      const R = makeR(hash(seedText));
      const g = p.gen(R);
      g.parts.forEach((pt, j) => {
        pt.pid = p.id + "." + (j + 1); pt.label = "abcdefghij"[j];
        if (pt.type === "mc" && !pt.keepOrder) pt.choices = R.shuffle(pt.choices);
      });
      return g;
    }
    function build(id) {
      return cfg.problems.map((p, i) => Object.assign({ def: p, num: i + 1 }, genProblem(p, ASSIGNMENT + "|" + norm(id) + "|" + p.id)));
    }
    const allParts = () => P.flatMap(pr => pr.parts.map(pt => ({ pr, pt })));

    /* ---------- state ---------- */
    let S = null, P = [];
    const ui = { msg: {}, draft: {}, open: {} };
    const blankPart = () => ({ attempts: 0, correct: false, firstTry: false, locked: false, last: "", wrong: [] });
    const blankProb = () => ({ hint: false, help: false, sec: 0 });
    function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* works without storage */ } }
    function restore() { try { const d = JSON.parse(localStorage.getItem(KEY) || "null"); if (d && d.id && d.name && d.parts && d.assignment === ASSIGNMENT) return d; } catch (e) { /* ignore */ } return null; }
    function fill() {
      P.forEach(pr => { S.probs[pr.def.id] = Object.assign(blankProb(), S.probs[pr.def.id]); pr.parts.forEach(pt => { S.parts[pt.pid] = Object.assign(blankPart(), S.parts[pt.pid]); }); });
    }
    function begin(id, name, block) {
      S = { assignment: ASSIGNMENT, id, name, period: block, startedAt: Date.now(), finishedAt: null, totalSec: 0, parts: {}, probs: {} };
      P = build(id); fill(); save(); renderAll(); touch();
    }
    const resolved = st => st.correct || st.locked;
    const counts = () => {
      const a = allParts(), sts = a.map(x => S.parts[x.pt.pid]);
      return { total: a.length, correct: sts.filter(s => s.correct).length, done: sts.filter(resolved).length, first: sts.filter(s => s.firstTry).length, tries: sts.reduce((n, s) => n + s.attempts, 0) };
    };

    /* ---------- page frame ---------- */
    function frame() {
      const c = S ? counts() : null;
      return `<header class="wa-top"><div class="in"><div>
          <div class="wa-eyebrow">${esc(cfg.course || "")}</div><h1>${esc(cfg.title)}</h1>
          <div class="wa-who">${S ? esc(S.name) + " · ID " + esc(S.id) + (S.period ? " · " + esc(S.period) : "") : "Sign in with your school ID to get your own numbers."}${PREVIEW ? " · <b>Preview: nothing is sent</b>" : ""}</div></div>
          ${S ? `<div class="wa-score" aria-live="polite"><div class="box"><b id="waScore">${c.correct}/${c.total}</b><span>points</span></div>
            <div class="box"><b>${Math.round(100 * c.correct / c.total)}%</b><span>score</span></div><div class="box"><b id="waTime">${clock(S.totalSec)}</b><span>active time</span></div></div>` : ""}
        </div></header>` +
        (S ? `<nav class="wa-bar" aria-label="Problems"><div class="in"><ul class="wa-jump" id="waJump"></ul>
          <a class="btn" href="#waReport">My report</a><button class="btn" type="button" id="waSwitch">Switch student</button>
          <span class="sync" id="waSync" role="status" aria-live="polite">${esc(syncText)}</span></div></nav>` : "") +
        `<main class="wa-main" id="waMain"></main>`;
    }
    function renderAll() {
      root.innerHTML = frame();
      const main = document.getElementById("waMain");
      if (!S) { main.innerHTML = signIn(); return; }
      main.innerHTML = intro() + P.map(probHtml).join("") + `<section class="wa-report" id="waReport" aria-labelledby="waRepT"></section>`;
      renderJump(); renderReport();
    }
    function signIn() {
      return `<form class="wa-sign" id="waSign" autocomplete="off"><h2>Sign in</h2>
        <p class="wa-note">Your school ID number gives you your own numbers. Your answers, tries and time are sent to your teacher.</p>
        <label for="waId">School ID number</label><input id="waId" inputmode="numeric" autocomplete="off">
        <label for="waName">First and last name</label><input id="waName" autocomplete="off">
        <label for="waBlock">Class</label><select id="waBlock"><option value="">Choose your block</option>${(cfg.blocks || ["A Block", "B Block"]).map(b => `<option>${esc(b)}</option>`).join("")}</select>
        <p class="err" id="waErr" role="alert"></p><button class="btn primary" type="submit">Start</button></form>`;
    }
    function intro() {
      return `<div class="wa-intro">${cfg.intro || ""}<p class="wa-note">Numerical answers are correct within ${Math.round(TOL * 100)}%. Answers are shown to ${SF} significant figures. You get ${TRIES} submissions for each calculation, fewer for multiple choice. <b>Hint</b> and <b>Watch It</b> (a worked example with different numbers) are always available.</p></div>` +
        (cfg.formulas ? `<details class="wa-sheet"><summary>Formula sheet</summary><div class="grid">${cfg.formulas.map(f => `<div class="f"><b>${f[0]}</b><span>${f[1]}</span></div>`).join("")}</div></details>` : "");
    }
    function renderJump() {
      const j = document.getElementById("waJump"); if (!j) return;
      j.innerHTML = P.map(pr => {
        const sts = pr.parts.map(pt => S.parts[pt.pid]), all = sts.every(s => s.correct), fin = sts.every(resolved), any = sts.some(s => s.attempts);
        return `<li><a href="#prob-${pr.num}" class="${all ? "ok" : fin ? "done" : any ? "part" : ""}" aria-label="Problem ${pr.num}${all ? ", all correct" : fin ? ", finished" : any ? ", started" : ""}">${pr.num}</a></li>`;
      }).join("");
      const c = counts(), sc = document.getElementById("waScore");
      if (sc) { sc.textContent = c.correct + "/" + c.total; sc.parentElement.nextElementSibling.querySelector("b").textContent = Math.round(100 * c.correct / c.total) + "%"; }
    }

    /* ---------- one problem ---------- */
    function probHtml(pr) {
      const ps = S.probs[pr.def.id], got = pr.parts.filter(pt => S.parts[pt.pid].correct).length;
      let h = `<section class="wa-prob" id="prob-${pr.num}" data-prob="${pr.num - 1}">
        <header><span class="num">${pr.num}.</span><span class="pts">${got}/${pr.parts.length} point${pr.parts.length > 1 ? "s" : ""}</span><span class="ttl">${esc(pr.def.title)}</span><span class="tag">${esc(pr.def.kind || "")}</span></header>
        <div class="body"><div class="txt">${pr.text}</div>${pr.fig || ""}</div>`;
      h += pr.parts.map(pt => partHtml(pr, pt)).join("");
      h += `<div class="tools"><button class="btn" type="button" data-hint="${pr.num - 1}" aria-expanded="${!!ui.open["h" + pr.num]}">Hint</button>
        <button class="btn" type="button" data-watch="${pr.num - 1}" aria-expanded="${!!ui.open["w" + pr.num]}">Watch It: worked example</button></div>`;
      if (ui.open["h" + pr.num]) h += `<div class="hint"><b>Hint:</b> ${pr.hint}</div>`;
      if (ui.open["w" + pr.num]) h += watchHtml(pr);
      return h + `</section>`;
    }
    function partHtml(pr, pt) {
      const st = S.parts[pt.pid], msg = ui.msg[pt.pid] || "", mx = maxTries(pt), fin = resolved(st);
      const ask = `<p class="ask"><b class="lab">(${pt.label})</b>${pt.ask}</p>`;
      let h = `<div class="wa-part" data-part="${pt.pid}">` + (pr.parts.length > 1 || pt.ask ? ask : "");
      if (pt.type === "num") {
        const val = fin ? st.last : (ui.draft[pt.pid] != null ? ui.draft[pt.pid] : st.last);
        h += `<form class="wa-ans" data-pform="${pt.pid}" autocomplete="off"><label class="sr" for="in-${pt.pid}">Answer for part ${pt.label}${pt.unit ? " in " + pt.unit : ""}</label>
          <input type="text" id="in-${pt.pid}" inputmode="decimal" value="${esc(val)}" class="${st.correct ? "ok" : st.locked || (st.attempts && msg) ? "no" : ""}" ${fin ? "disabled" : ""}>
          <span class="unit">${pt.unit || ""}</span>${fin ? "" : `<button class="btn primary" type="submit">Submit Answer</button>`}
          <span class="mark ${st.correct ? "ok" : st.locked ? "no" : ""}" aria-hidden="true">${st.correct ? "✓" : st.locked ? "✗" : ""}</span></form>`;
      } else if (pt.type === "mc") {
        h += `<form data-pform="${pt.pid}"><div class="wa-mc" role="radiogroup" aria-label="Choices for part ${pt.label}">` + pt.choices.map((c, k) => {
          const right = (st.correct || st.locked) && c === pt.answer, wrong = st.wrong.includes(c);
          return `<label class="${right ? "ok" : wrong ? "no" : ""}"><input type="radio" name="mc-${pt.pid}" value="${k}" ${fin || wrong ? "disabled" : ""} ${right && st.correct ? "checked" : ""}><span>${c}</span></label>`;
        }).join("") + `</div>${fin ? "" : `<button class="btn primary" type="submit">Submit Answer</button>`}</form>`;
      } else {
        const val = ui.draft[pt.pid] != null ? ui.draft[pt.pid] : st.last, min = pt.minWords || 15;
        h += `<form class="wa-short" data-pform="${pt.pid}"><label class="sr" for="in-${pt.pid}">Your answer</label>
          <textarea id="in-${pt.pid}" data-min="${min}">${esc(val)}</textarea>
          <div class="row"><button class="btn primary" type="submit">${st.correct ? "Update my answer" : "Submit Answer"}</button><span class="wc" id="wc-${pt.pid}">${words(val)} words (at least ${min})</span></div></form>`;
      }
      if (pt.type !== "short") h += `<div class="meta">Submissions used: ${st.attempts}/${mx}</div>`;
      if (st.correct) h += `<p class="fb good">${pt.type === "short" ? "Submitted. Your teacher will read it." : st.firstTry ? "Correct on the first try." : "Correct."}</p>`;
      else if (st.locked) h += `<p class="fb lock">No submissions left. The correct answer is ${pt.type === "num" ? "<b>" + sig(pt.answer, pt.sf || SF) + (pt.unit ? " " + pt.unit : "") + "</b>" : "<b>" + pt.answer + "</b>"}.</p>`;
      else if (msg) h += `<p class="fb bad" role="status">${msg}</p>`;
      if ((st.correct || st.locked) && pt.sol) h += `<div class="sol ${st.locked ? "lockd" : ""}">${pt.sol}</div>`;
      if (st.correct && pt.model) h += `<div class="model"><b>A strong answer:</b> ${pt.model}</div>`;
      return h + `</div>`;
    }
    function watchHtml(pr) {
      return `<div class="watch"><h4>Worked example: the same kind of problem with different numbers</h4>
        <ol>${pr.steps.map(s => `<li>${s}</li>`).join("")}</ol></div>`;
    }
    function rerender(pi, focusSel) {
      const old = document.getElementById("prob-" + (pi + 1)); if (!old) return;
      const tmp = document.createElement("div"); tmp.innerHTML = probHtml(P[pi]); old.replaceWith(tmp.firstElementChild);
      renderJump(); renderReport();
      if (focusSel) { const el = document.querySelector(focusSel); if (el) { el.focus(); if (el.select && el.tagName === "INPUT") el.select(); } }
    }

    /* ---------- checking an answer ---------- */
    function submit(pi, pt, form) {
      const st = S.parts[pt.pid];
      if (st.locked || (st.correct && pt.type !== "short")) return;
      let ok = false, msg = "", focus = null;
      if (pt.type === "num") {
        const raw = form.querySelector("input").value, x = parseNum(raw); ui.draft[pt.pid] = raw;
        if (isNaN(x)) { ui.msg[pt.pid] = "Enter a number, like 0.025 or −12. You can add the unit after it."; rerender(pi, "#in-" + cssId(pt.pid)); return; }
        ok = near(x, pt.answer) || Math.abs(x - roundSF(pt.answer, pt.sf || SF)) <= 1e-9 * Math.abs(pt.answer); st.last = fmt(x, 6);
        if (!ok) msg = (pt.wrong && pt.wrong(x)) || (pt.answer !== 0 && near(-x, pt.answer) ? "Right size, but check the sign. Which way does it point?" : "") || "Not quite. Check your setup, your units and your arithmetic.";
        focus = "#in-" + cssId(pt.pid);
      } else if (pt.type === "mc") {
        const sel = form.querySelector("input[type=radio]:checked");
        if (!sel) { ui.msg[pt.pid] = "Choose an answer first."; rerender(pi); return; }
        const c = pt.choices[+sel.value]; st.last = c.replace(/<[^>]+>/g, "");
        ok = c === pt.answer; if (!ok) { st.wrong.push(c); msg = (pt.wrong && pt.wrong(c)) || "Not quite."; }
      } else {
        const raw = form.querySelector("textarea").value, n = words(raw), min = pt.minWords || 15; ui.draft[pt.pid] = raw;
        if (n < min) { ui.msg[pt.pid] = `Write at least ${min} words. You have ${n}. Explain your reasoning in full sentences.`; rerender(pi, "#in-" + cssId(pt.pid)); return; }
        if (st.correct) { st.last = raw.trim(); ui.msg[pt.pid] = ""; save(); touch(); rerender(pi); return; }
        ok = true; st.last = raw.trim();
      }
      st.attempts++;
      if (ok) { st.correct = true; st.firstTry = st.attempts === 1; msg = ""; }
      else if (st.attempts >= maxTries(pt)) { st.locked = true; msg = ""; }
      else { const left = maxTries(pt) - st.attempts; msg += ` <span class="left">${left} submission${left === 1 ? "" : "s"} left.</span>`; }
      ui.msg[pt.pid] = msg;
      const c = counts(); if (c.done === c.total && !S.finishedAt) S.finishedAt = Date.now();
      save(); touch(); rerender(pi, ok || st.locked ? null : focus);
    }
    const cssId = s => s.replace(/\./g, "\\.");

    /* ---------- report rows (same format as every other sim) ---------- */
    function rowsFor() {
      let n = 0;
      return P.flatMap(pr => pr.parts.map(pt => {
        const st = S.parts[pt.pid], ps = S.probs[pr.def.id];
        return { student_id: S.id, student: S.name, block: S.period, assignment: ASSIGNMENT, question: ++n,
          topic: `${pr.num}${pt.label} ${pr.def.topic}${pt.topic ? ": " + pt.topic : ""}`, given: pr.given || "",
          correct_answer: pt.type === "num" ? sig(pt.answer, pt.sf || SF).replace("−", "-") : pt.type === "mc" ? pt.answer.replace(/<[^>]+>/g, "") : "short answer (completion)",
          last_answer: st.last, result: st.correct ? "correct" : st.attempts ? "incorrect" : "not attempted",
          first_try: st.firstTry ? "yes" : "no", attempts: st.attempts, hint_shown: ps.hint ? "yes" : "no", worked_example_opened: ps.help ? "yes" : "no",
          seconds: Math.round(ps.sec / pr.parts.length) };
      }));
    }
    function summaryFor() {
      const c = counts();
      return { student_id: S.id, student: S.name, block: S.period, assignment: ASSIGNMENT, status: c.done === c.total ? "Complete" : c.tries ? "In progress" : "Not started",
        correct: c.correct, first_try_correct: c.first, questions: c.total, total_attempts: c.tries,
        hints_shown: P.filter(pr => S.probs[pr.def.id].hint).length, worked_examples_opened: P.filter(pr => S.probs[pr.def.id].help).length,
        active_minutes: Math.round(S.totalSec / 6) / 10, started: stamp(S.startedAt), finished: S.finishedAt ? stamp(S.finishedAt) : "" };
    }
    function renderReport() {
      const box = document.getElementById("waReport"); if (!box) return;
      const c = counts(), rows = rowsFor();
      box.innerHTML = `<h2 id="waRepT">My report</h2><div class="sum"><div><b>${c.correct}/${c.total}</b><span>points</span></div><div><b>${c.first}</b><span>right on the first try</span></div>
        <div><b>${c.done}/${c.total}</b><span>parts finished</span></div><div><b>${c.tries}</b><span>submissions</span></div><div><b id="waTime2">${clock(S.totalSec)}</b><span>active time</span></div></div>
        <div class="tbl"><table><tr><th>Part</th><th>Topic</th><th>Your answer</th><th>Result</th><th>Tries</th></tr>${rows.map(r => `<tr><td>${esc(r.topic.split(" ")[0])}</td><td>${esc(r.topic.slice(r.topic.indexOf(" ") + 1))}</td>
          <td>${esc(String(r.last_answer).slice(0, 80))}${String(r.last_answer).length > 80 ? "…" : ""}</td><td><span class="pill ${r.result === "correct" ? "correct" : r.result === "incorrect" ? "incorrect" : "na"}">${r.result}</span></td><td>${r.attempts}</td></tr>`).join("")}</table></div>
        <div class="row"><button class="btn primary" type="button" id="waCsv">Download my report (CSV)</button><button class="btn" type="button" id="waCopy">Copy my report</button><span class="wa-note" id="waNote" role="status"></span></div>
        <p class="wa-note" id="waSync2">${esc(syncText)}</p><textarea class="csvbox" id="waBox" readonly hidden aria-label="Report text"></textarea>`;
    }
    function toCsv(rows) {
      const cols = Object.keys(rows[0]), cell = v => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      return [cols.join(",")].concat(rows.map(r => cols.map(k => cell(r[k])).join(","))).join("\r\n");
    }
    const inClaude = !!(window.claude && typeof window.claude.use === "function");
    const dlReady = inClaude ? window.claude.use("downloads").catch(() => null) : Promise.resolve(null);
    async function saveCsv() {
      const text = toCsv(rowsFor()), filename = (ASSIGNMENT + " " + S.id).replace(/[^a-z0-9]+/gi, "-").toLowerCase() + ".csv", note = document.getElementById("waNote"), box = document.getElementById("waBox");
      const fallback = why => { note.textContent = why + " The text is below, so you can copy it."; box.value = text; box.hidden = false; };
      if (inClaude) { const dl = await dlReady; if (!dl) { fallback("Downloading isn't available here."); return; } try { await dl.save({ filename, data: "﻿" + text }); note.textContent = "Saved " + filename + "."; } catch (e) { fallback("The download didn't go through."); } return; }
      try { const url = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv" })), a = document.createElement("a"); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); note.textContent = "Saved " + filename + "."; }
      catch (e) { fallback("The download didn't go through."); }
    }
    function copyCsv() {
      const text = toCsv(rowsFor()), note = document.getElementById("waNote"), box = document.getElementById("waBox");
      const manual = () => { box.value = text; box.hidden = false; box.focus(); box.select(); note.textContent = "Press Ctrl+C (or ⌘C) to copy."; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => { note.textContent = "Copied."; }, manual); else manual();
    }

    /* ---------- send results to the class Google Sheet ----------
       The whole record goes each time and the sheet replaces this student's rows, so repeats and retries never duplicate. */
    let dirty = false, sending = false, sendTimer = 0, lastSend = 0;
    let syncText = PREVIEW ? "Preview: results are not sent anywhere." : "";
    function setSync(t) { syncText = t; ["waSync", "waSync2"].forEach(id => { const e = document.getElementById(id); if (e) e.textContent = t; }); }
    const payload = () => JSON.stringify({ v: 1, summary: summaryFor(), detail: rowsFor() });
    // at most one send every 10 seconds while working (a whole class at once can swamp the sheet), right away when everything is finished
    function touch() {
      if (!REPORT_URL || !S) return; dirty = true; clearTimeout(sendTimer);
      const c = counts(); sendTimer = setTimeout(sync, c.done === c.total ? 1500 : Math.max(1500, lastSend + 10000 - Date.now()));
    }
    async function sync() {
      if (!REPORT_URL || !S || sending || !dirty) return;
      sending = true; dirty = false; lastSend = Date.now();
      try {
        const res = await fetch(REPORT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: payload() });
        const j = await res.json(); if (!j || !j.ok) throw new Error((j && j.error) || "refused");
        setSync("Sent to your teacher at " + stamp(Date.now()).slice(11) + ".");
      } catch (e) { dirty = true; setSync("Not sent yet. Keep this page open: it will try again in a few seconds."); }
      sending = false;
    }
    setInterval(() => { if (dirty) sync(); }, 15000 + Math.floor(Math.random() * 10000));
    window.addEventListener("beforeunload", e => { if (REPORT_URL && S && (dirty || sending)) { e.preventDefault(); e.returnValue = ""; } });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && dirty && REPORT_URL && S && navigator.sendBeacon) { try { navigator.sendBeacon(REPORT_URL, new Blob([payload()], { type: "text/plain;charset=utf-8" })); } catch (e) { /* next visit sends it */ } }
    });

    /* ---------- events ---------- */
    // forms work even where form submission is blocked (an embedded preview)
    const fireSubmit = f => f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    root.addEventListener("click", e => { const b = e.target.closest('button[type="submit"]'), f = b && b.closest("form"); if (f) { e.preventDefault(); fireSubmit(f); } }, true);
    root.addEventListener("keydown", e => { if (e.key !== "Enter" || e.isComposing) return; const t = e.target; if (t.matches && t.matches("form input[type=text], form input:not([type])")) { e.preventDefault(); fireSubmit(t.closest("form")); } }, true);
    let lastProb = -1;
    root.addEventListener("pointerdown", e => { const s = e.target.closest("[data-prob]"); if (s) lastProb = +s.dataset.prob; });
    root.addEventListener("focusin", e => { const s = e.target.closest("[data-prob]"); if (s) lastProb = +s.dataset.prob; });
    root.addEventListener("submit", e => {
      e.preventDefault();
      const f = e.target;
      if (f.id === "waSign") {
        const id = document.getElementById("waId").value.replace(/\s+/g, ""), n = document.getElementById("waName").value.replace(/\s+/g, " ").trim(), b = document.getElementById("waBlock").value, err = document.getElementById("waErr");
        if (!(PREVIEW ? /^\d{1,10}$/.test(id) : ID_RULE.test(id))) { err.textContent = "Enter your school ID number. It's the number at the start of your school email."; document.getElementById("waId").focus(); return; }
        if (!n) { err.textContent = "Enter your name."; document.getElementById("waName").focus(); return; }
        if (!b) { err.textContent = "Choose your block."; document.getElementById("waBlock").focus(); return; }
        begin(id, n, b); return;
      }
      const pid = f.dataset.pform; if (!pid) return;
      const pi = P.findIndex(pr => pr.parts.some(pt => pt.pid === pid)), pt = P[pi].parts.find(x => x.pid === pid);
      submit(pi, pt, f);
    });
    root.addEventListener("input", e => {
      const f = e.target.closest("[data-pform]"); if (!f) return;
      ui.draft[f.dataset.pform] = e.target.value;
      if (e.target.tagName === "TEXTAREA") { const wc = document.getElementById("wc-" + f.dataset.pform); if (wc) wc.textContent = words(e.target.value) + " words (at least " + e.target.dataset.min + ")"; }
    });
    let switchArmed = 0;
    root.addEventListener("click", e => {
      const t = e.target.closest("button"); if (!t) return;
      if (t.dataset.hint != null) { const pi = +t.dataset.hint, k = "h" + (pi + 1); ui.open[k] = !ui.open[k]; if (ui.open[k] && !S.probs[P[pi].def.id].hint) { S.probs[P[pi].def.id].hint = true; save(); touch(); } rerender(pi, `[data-hint="${pi}"]`); }
      else if (t.dataset.watch != null) { const pi = +t.dataset.watch, k = "w" + (pi + 1); ui.open[k] = !ui.open[k]; if (ui.open[k] && !S.probs[P[pi].def.id].help) { S.probs[P[pi].def.id].help = true; save(); touch(); } rerender(pi, `[data-watch="${pi}"]`); }
      else if (t.id === "waCsv") saveCsv();
      else if (t.id === "waCopy") copyCsv();
      else if (t.id === "waSwitch") {
        if (!switchArmed) { t.textContent = "Erase this work and switch?"; switchArmed = setTimeout(() => { switchArmed = 0; t.textContent = "Switch student"; }, 4000); return; }
        clearTimeout(switchArmed); switchArmed = 0; try { localStorage.removeItem(KEY); } catch (err) { /* ignore */ }
        S = null; P = []; ui.msg = {}; ui.draft = {}; ui.open = {}; renderAll();
      }
    });

    /* ---------- active-time clock: only while the tab is visible and the student is doing something ---------- */
    let lastAct = Date.now(), ticks = 0;
    ["pointerdown", "keydown", "input", "wheel", "touchstart", "scroll"].forEach(ev => document.addEventListener(ev, () => { lastAct = Date.now(); }, { passive: true }));
    setInterval(() => {
      if (!S || S.finishedAt || document.hidden || Date.now() - lastAct > IDLE_SEC * 1000) return;
      S.totalSec++;
      if (lastProb >= 0 && P[lastProb]) S.probs[P[lastProb].def.id].sec++;
      ["waTime", "waTime2"].forEach(id => { const e = document.getElementById(id); if (e) e.textContent = clock(S.totalSec); });
      if (++ticks % 5 === 0) save();
      if (ticks % 60 === 0) touch();
    }, 1000);


    /* ---------- start ---------- */
    const old = restore();
    if (old) { S = old; P = build(S.id); fill(); }
    renderAll(); if (S) touch();
  }
})();
