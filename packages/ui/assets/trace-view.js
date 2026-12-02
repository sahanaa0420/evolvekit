/* EvolveKit trace viewer. Standalone (no dependencies); used by the dashboard and by exported HTML files.
   Everything from a trace is untrusted text: it is only ever inserted with textContent, never as HTML. */
(function (g) {
  "use strict";
  var KIND = {
    prompt: ["Task"], text: ["Assistant"], thinking: ["Thinking"], tool_call: ["Tool"],
    tool_result: ["Result"], decision: ["Policy"], approval: ["Approval"], skill: ["Skill"],
    diff: ["Diff"], handoff: ["Board"], review: ["Critic"], curation: ["Curation"], evolution: ["Supervisor"], usage: ["Metering"], status: ["Status"], result: ["Finished"]
  };
  var KINDS = Object.keys(KIND);
  var SVG_NS = "http://www.w3.org/2000/svg"; /* an XML namespace id, not a network address */
  /* replay icons: 16px, 1.5 stroke, currentColor; the same drawing grammar as the dashboard's ico() */
  var ICON = { play: ["", "M5 3.5l7 4.5-7 4.5z"], pause: ["M5.5 3.5v9M10.5 3.5v9"], first: ["M4 3.5v9", "M12 3.5L6 8l6 4.5z"], prev: ["", "M11 3.5L5 8l6 4.5z"],
    next: ["", "M5 3.5l6 4.5-6 4.5z"], last: ["M12 3.5v9", "M4 3.5L10 8l-6 4.5z"] };
  function icon(name) {
    var d = ICON[name], g = document.createElementNS(SVG_NS, "svg");
    [["viewBox", "0 0 16 16"], ["width", "14"], ["height", "14"], ["aria-hidden", "true"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.5"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]].forEach(function (a) { g.setAttribute(a[0], a[1]); });
    if (d[0]) { var p1 = document.createElementNS(SVG_NS, "path"); p1.setAttribute("d", d[0]); g.append(p1); }
    if (d[1]) { var p2 = document.createElementNS(SVG_NS, "path"); p2.setAttribute("d", d[1]); p2.setAttribute("fill", "currentColor"); p2.setAttribute("stroke", "none"); g.append(p2); }
    return g;
  }
  var CSS = [
    ".evk{--p:var(--panel,#fff);--i:var(--ink,#111);--m:var(--mut,#595959);--l:var(--line,#dcdcdc);--l2:var(--line2,#b8b8b8);--a:var(--acc,#111);--a2:var(--acc2,#ececec);--c:var(--code,#f0f0f0);--ok-:var(--ok,#17683b);--okb:var(--okbg,#edf6f0);--w:var(--warn,#8a4b00);--wb:var(--warnbg,#fbf3e4);--b:var(--bad,#a3271d);--bb:var(--badbg,#fbeeec);--n:var(--info,#1d4ed8);--nb:var(--infobg,#eef3fb);color:var(--i)}",
    ".evk *{box-sizing:border-box}.evk .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.evk .sp{flex:1}",
    ".evk .bar1{background:var(--p);border:1px solid var(--l);border-radius:3px;padding:10px 12px;margin:0 0 12px;display:grid;gap:8px}",
    ".evk input[type=search],.evk select{font:inherit;color:var(--i);background:var(--p);border:1px solid var(--l);border-radius:3px;padding:5px 9px}",
    ".evk input[type=search]{min-width:240px;flex:1}.evk input[type=range]{flex:1;min-width:140px;accent-color:var(--a)}",
    ".evk button{font:inherit;font-weight:600;border:1px solid var(--l);background:var(--p);color:var(--i);padding:4px 10px;border-radius:3px;cursor:pointer}.evk button:hover{background:var(--c)}.evk button{display:inline-flex;align-items:center;gap:6px}.evk button.on{background:var(--a);border-color:var(--a);color:var(--on-acc,#fff)}",
    ".evk .chip{border:1px solid var(--l);border-radius:2px;padding:2px 10px;font-size:12px;font-weight:600;display:inline-flex;gap:5px;align-items:center}.evk .chip.off{opacity:.45;text-decoration:line-through}",
    ".evk .badge{display:inline-flex;align-items:center;gap:6px;padding:1px 8px;border-radius:2px;font-size:11.5px;font-weight:600;border:1px solid var(--l2,var(--l));color:var(--i);white-space:nowrap}",
    ".evk .ok,.evk .info,.evk .acc,.evk .warn,.evk .bad{background:none;color:var(--i)}.evk .chip.acc{border-color:var(--i)}.evk .badge.bad:before,.evk .badge.warn:before{content:'';width:6px;height:6px;flex:none}.evk .badge.bad:before{background:var(--b)}.evk .badge.warn:before{background:var(--w)}",
    ".evk .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));margin:0 0 12px;border-top:1px solid var(--i);border-bottom:1px solid var(--l)}.evk .stat{padding:10px 14px;border-left:1px solid var(--l)}.evk .stat:first-child{border-left:0;padding-left:0}.evk .stat b{font:600 24px/1.1 EvkDisplay,system-ui,sans-serif;display:block;font-variant-numeric:tabular-nums}.evk .stat span{color:var(--m);font-size:11px;font-weight:650;letter-spacing:.12em;text-transform:uppercase}",
    ".evk .chart{background:var(--p);border:1px solid var(--l);border-radius:3px;padding:8px 12px;margin:0 0 12px}.evk .chart svg{width:100%;height:96px;display:block}",
    ".evk .tl{position:relative;margin-left:8px;padding-left:20px}.evk .tl:before{content:'';position:absolute;left:0;top:4px;bottom:4px;width:4px;border-left:1px solid var(--i);border-right:1px solid var(--i)}",
    ".evk .st{position:relative;margin:0 0 8px;background:var(--p);border:1px solid var(--l);border-radius:3px;padding:0}.evk .st:before{content:'';position:absolute;left:-21px;top:12px;width:6px;height:12px;border-radius:0;background:var(--p);border:1px solid var(--i)}",
    ".evk .st.k-prompt:before{background:var(--i);border-color:var(--i)}.evk .st.fail:before{background:var(--b);border-color:var(--b)}.evk .st.blocked:before{background:var(--w);border-color:var(--w)}",
    ".evk .st.cur{border-color:var(--i);box-shadow:inset 0 0 0 1px var(--i)}.evk .st.new{animation:evkflash 1.6s ease-out}@keyframes evkflash{from{background:var(--wb)}to{background:var(--p)}}",
    ".evk .hd{display:flex;gap:8px;align-items:center;padding:7px 10px;cursor:pointer;flex-wrap:wrap}.evk .hd .t{color:var(--m);font:11.5px ui-monospace,Menlo,monospace;min-width:56px}.evk .hd .ti{flex:1;min-width:160px;word-break:break-word}",
    ".evk .bd{padding:0 10px 10px;display:grid;gap:8px}.evk .sub{border:1px solid var(--l);border-radius:3px;padding:6px 10px}",
    ".evk .lbl{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--m);font-weight:600;margin:0 0 2px}",
    ".evk pre{background:var(--c);border-radius:3px;padding:8px 10px;margin:0;overflow:auto;max-height:320px;white-space:pre-wrap;word-break:break-word;font:12.5px ui-monospace,Menlo,Consolas,monospace}",
    ".evk .msg{white-space:pre-wrap;word-break:break-word}.evk .mut{color:var(--m)}",
    ".evk .df{font:12.5px ui-monospace,Menlo,monospace;border:1px solid var(--l);border-radius:3px;overflow:auto;max-height:320px}.evk .df div{padding:0 8px;white-space:pre-wrap;word-break:break-word}.evk .df .d{background:var(--bb);color:var(--b)}.evk .df .a{background:var(--okb);color:var(--ok-)}.evk .df .f{background:var(--c);color:var(--m);font-weight:600}",
    ".evk .kvl{display:grid;grid-template-columns:110px minmax(0,1fr);gap:3px 12px;font-size:12.5px}.evk .kvl .k{color:var(--m)}.evk .kvl .v{overflow-wrap:anywhere}",
    ".evk .slim{padding:3px 10px;font-size:12.5px;color:var(--m)}.evk .slim .hd{padding:2px 0;cursor:default}",
    ".evk .live{color:var(--i);font-weight:700}.evk .live:before{background:var(--b)!important}.evk .live:before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;background:currentColor;margin-right:6px;vertical-align:1px;animation:evkp 1.2s infinite}@keyframes evkp{50%{opacity:.25}}",
    ".evk .tags span{margin:0 4px 4px 0}.evk .empty{color:var(--m);text-align:center;padding:26px}.evk .note{border-radius:3px;padding:8px 12px;background:var(--nb);color:var(--n);margin:0 0 8px;font-size:13px}.evk .note.warn{background:var(--wb);color:var(--w)}"
  ].join("\n");

  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
      else if (k === "value") e.value = v;
      else if (v === true) e.setAttribute(k, "");
      else e.setAttribute(k, v);
    }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(e, x); }); return; }
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  function fmtMs(ms) {
    if (ms == null || isNaN(ms)) return "–";
    if (ms < 1000) return Math.round(ms) + "ms";
    if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
    return Math.floor(ms / 60000) + "m" + String(Math.round((ms % 60000) / 1000)).padStart(2, "0") + "s";
  }
  function fmtN(n) { return n == null ? "–" : n >= 10000 ? (n / 1000).toFixed(1) + "k" : String(n); }
  function usd(x) { return x == null ? "–" : "$" + Number(x).toFixed(4); }
  function pretty(v) { try { return typeof v === "string" ? v : JSON.stringify(v, null, 2); } catch { return String(v); } }
  function hay(e) {
    return [e.title, e.text, e.tool, e.rule, e.reason, e.resource, e.skill, e.file, e.task, e.by, e.effect, e.approvalClass, e.input !== undefined ? pretty(e.input) : ""].filter(Boolean).join("\n").toLowerCase();
  }
  var CALLISH = { tool_call: 1, tool_result: 1, decision: 1, approval: 1, skill: 1, diff: 1 };

  function buildSteps(events) {
    var aprCall = {}, byCall = {}, steps = [];
    events.forEach(function (e) { if (e.kind === "decision" && e.approvalId && e.callId) aprCall[e.approvalId] = e.callId; });
    events.forEach(function (e) {
      var cid = e.callId || (e.approvalId && aprCall[e.approvalId]);
      if (cid && CALLISH[e.kind]) {
        var s = byCall[cid];
        if (!s) { s = { key: "c:" + cid, events: [], ts: e.ts }; byCall[cid] = s; steps.push(s); }
        s.events.push(e);
      } else steps.push({ key: e.id || "s" + steps.length, events: [e], ts: e.ts });
    });
    steps.forEach(function (s) {
      s.head = s.events.filter(function (e) { return e.kind === "tool_call"; })[0] || s.events[0];
      s.kind = s.head.kind;
      s.fail = s.events.some(function (e) { return (e.kind === "tool_result" && e.ok === false) || e.effect === "deny" || (e.kind === "result" && e.ok === false); });
      s.blocked = s.events.some(function (e) { return e.effect === "needs-approval" || (e.kind === "approval" && e.status === "pending"); }) &&
        !s.events.some(function (e) { return e.kind === "approval" && e.status !== "pending"; });
    });
    return steps;
  }

  function kvList(rows) {
    return h("div", { class: "kvl" }, rows.filter(function (r) { return r[1]; }).map(function (r) {
      return [h("div", { class: "k" }, r[0]), h("div", { class: "v" }, String(r[1]))];
    }).reduce(function (a, b) { return a.concat(b); }, []));
  }
  function mount(root, opts) {
    if (!document.getElementById("evk-trace-css")) document.head.append(h("style", { id: "evk-trace-css" }, CSS));
    var S = {
      events: [], summary: null, live: !!opts.live, notes: opts.notes || [], run: opts.run || {},
      kinds: new Set(KINDS), q: "", tool: "", problems: false, follow: true, openAll: false,
      open: {}, replay: false, i: 0, playing: false, speed: 1, timer: null, fresh: {}, seen: {}
    };
    var el = h("div", { class: "evk" });
    root.replaceChildren(el);

    function visibleSteps() {
      var q = S.q.trim().toLowerCase();
      var steps = buildSteps(S.events);
      return steps.filter(function (s) {
        return s.events.some(function (e) {
          if (!S.kinds.has(e.kind)) return false;
          if (S.tool && e.tool !== S.tool) return false;
          if (S.problems && !(e.ok === false || e.effect === "deny" || e.effect === "needs-approval" || (e.kind === "approval" && e.status === "pending"))) return false;
          return !q || hay(e).indexOf(q) >= 0;
        });
      });
    }

    function render() {
      var sum = S.summary || {};
      var t0 = S.events.length ? Date.parse(S.events[0].ts) : 0;
      var steps = visibleSteps();
      if (S.i >= steps.length) S.i = Math.max(0, steps.length - 1);
      var shown = S.replay ? steps.slice(0, S.i + 1) : steps;
      var cur = S.replay && steps[S.i] ? steps[S.i] : null;
      var prevScroll = window.scrollY;

      el.replaceChildren.apply(el, [].concat.apply([], [
        S.notes.map(function (n) { return h("div", { class: "note" + (/rebuilt|not recorded|no /i.test(n) ? " warn" : "") }, n); }),
        stats(sum),
        chart(sum, t0, cur),
        toolbar(steps),
        steps.length === 0 ? h("div", { class: "empty" }, S.events.length ? "Nothing matches the current filters." : "No trace events yet.") :
          h("div", { class: "tl", id: "evk-tl" }, shown.map(function (s) { return card(s, t0, cur === s); })),
        S.replay && steps.length > shown.length ? h("div", { class: "mut", style: "margin:6px 0 0 26px" }, (steps.length - shown.length) + " later step(s) hidden while replaying") : null
      ]).filter(Boolean));
      if (cur) {
        var c = el.querySelector(".st.cur");
        if (c && c.scrollIntoView) c.scrollIntoView({ block: "nearest" });
      } else if (S.live && S.follow && !S.replay) {
        var last = el.querySelector(".tl > .st:last-child");
        if (last && last.scrollIntoView) last.scrollIntoView({ block: "nearest" });
      } else window.scrollTo(0, prevScroll);
      S.fresh = {};
    }

    function stats(sum) {
      var tools = sum.tools || {}, nCalls = 0, nErr = 0;
      Object.keys(tools).forEach(function (k) { nCalls += tools[k].calls; nErr += tools[k].errors; });
      var d = sum.decisions || {}, a = sum.approvals || {};
      var cards = [
        ["Duration", fmtMs(sum.durationMs), S.live ? "running" : "total"],
        ["Cost", usd(sum.finalUsd), sum.finalKind ? sum.finalKind : "no metering"],
        ["Tool calls", nCalls, nErr + " failed"],
        ["Policy decisions", (d.allow || 0) + (d.granted || 0) + (d.deny || 0) + (d["needs-approval"] || 0), (d.allow || 0) + " allow · " + (d.deny || 0) + " deny · " + (d["needs-approval"] || 0) + " ask · " + (d.granted || 0) + " granted"],
        ["Approvals", (a.approved || 0) + (a.rejected || 0) + (a.pending || 0), (a.approved || 0) + " approved · " + (a.rejected || 0) + " rejected · " + (a.pending || 0) + " waiting" + (a.waitedMs ? " · waited " + fmtMs(a.waitedMs) : "")],
        ["Skills / files", (sum.skills || []).length + " / " + (sum.files || []).length, (sum.skills || []).join(", ") || "no skills consulted"]
      ];
      return h("div", { class: "stats" }, cards.map(function (c) { return h("div", { class: "stat" }, h("span", null, c[0]), h("b", null, c[1]), h("span", null, c[2])); }));
    }

    function chart(sum, t0, cur) {
      var pts = (sum.series || []).filter(function (p) { return p.usd != null || p.inputTokens != null; });
      var W = 600, H = 90, P = 6;
      var tEnd = S.events.length ? Date.parse(S.events[S.events.length - 1].ts) : t0, span = Math.max(1, tEnd - t0);
      var maxU = Math.max.apply(null, pts.map(function (p) { return p.usd || 0; }).concat([0.000001]));
      var maxT = Math.max.apply(null, pts.map(function (p) { return (p.inputTokens || 0) + (p.outputTokens || 0); }).concat([1]));
      var X = function (ts) { return P + (W - 2 * P) * (Date.parse(ts) - t0) / span; };
      var NS = SVG_NS;
      function sv(tag, at) { var n = document.createElementNS(NS, tag); for (var k in at) n.setAttribute(k, at[k]); return n; }
      var svg = sv("svg", { viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", role: "img", "aria-label": "Cost and tokens over time" });
      svg.append(sv("line", { x1: P, y1: H - P, x2: W - P, y2: H - P, stroke: "currentColor", "stroke-opacity": ".2" }));
      var cost = pts.filter(function (p) { return p.usd != null; });
      var tok = pts.filter(function (p) { return p.inputTokens != null; });
      if (tok.length > 1) svg.append(sv("polyline", { fill: "none", style: "stroke:var(--m)", "stroke-width": 1.6, "stroke-dasharray": "4 3", points: tok.map(function (p) { return X(p.ts).toFixed(1) + "," + (H - P - (H - 2 * P) * ((p.inputTokens || 0) + (p.outputTokens || 0)) / maxT).toFixed(1); }).join(" ") }));
      if (cost.length) svg.append(sv("polyline", { fill: "none", style: "stroke:var(--i)", "stroke-width": 2, points: cost.map(function (p) { return X(p.ts).toFixed(1) + "," + (H - P - (H - 2 * P) * p.usd / maxU).toFixed(1); }).join(" ") }));
      cost.forEach(function (p) {
        var c = sv("circle", { cx: X(p.ts).toFixed(1), cy: (H - P - (H - 2 * P) * p.usd / maxU).toFixed(1), r: 2.6, style: "fill:" + (p.kind === "actual" ? "var(--i)" : "var(--p);stroke:var(--i)") });
        var tt = sv("title", {}); tt.textContent = usd(p.usd) + " (" + (p.kind || "estimate") + ")"; c.append(tt); svg.append(c);
      });
      S.events.forEach(function (e) {
        var col = e.effect === "deny" ? "var(--b)" : e.effect === "needs-approval" || (e.kind === "approval" && e.status === "pending") ? "var(--w)" : e.kind === "approval" ? "var(--i)" : e.kind === "tool_result" && e.ok === false ? "var(--b)" : null;
        if (col) svg.append(sv("line", { x1: X(e.ts), x2: X(e.ts), y1: H - P - 7, y2: H - P, style: "stroke:" + col, "stroke-width": 2 }));
      });
      if (cur) svg.append(sv("line", { x1: X(cur.ts), x2: X(cur.ts), y1: 0, y2: H, style: "stroke:var(--i)", "stroke-width": 1.5, "stroke-dasharray": "2 2" }));
      var last = pts.filter(function (p) { return p.inputTokens != null; }).pop() || null;
      return h("div", { class: "chart" },
        h("div", { class: "row" }, h("b", null, "Metering over time"), h("span", { class: "mut" }, "solid = cost, dashed = tokens; ticks: red = denied or failed, amber = waiting on approval, ink = approved"), h("span", { class: "sp" }),
          last ? h("span", { class: "mut" }, "tokens in " + fmtN(last.inputTokens) + " · out " + fmtN(last.outputTokens)) : null),
        pts.length ? svg : h("div", { class: "empty", style: "padding:14px" }, "No metering was recorded for this run."));
    }

    function toolbar(steps) {
      var sum = S.summary || {}, counts = sum.byKind || {};
      var tools = Object.keys(sum.tools || {}).sort();
      var rangeMax = Math.max(0, steps.length - 1);
      return h("div", { class: "bar1" },
        h("div", { class: "row" },
          h("input", { type: "search", placeholder: "Search the trace (text, tool, rule, file, reason…)", value: S.q, "aria-label": "Search", oninput: function (ev) { S.q = ev.target.value; S.i = 0; rerenderKeepFocus(); } }),
          h("select", { "aria-label": "Tool filter", onchange: function (ev) { S.tool = ev.target.value; S.i = 0; render(); } }, h("option", { value: "" }, "All tools"), tools.map(function (t) { return h("option", { value: t, selected: t === S.tool }, t); })),
          h("button", { class: S.problems ? "on" : "", title: "Only failures, denials and pending approvals", onclick: function () { S.problems = !S.problems; S.i = 0; render(); } }, "Problems only"),
          h("button", { class: S.openAll ? "on" : "", onclick: function () { S.openAll = !S.openAll; S.open = {}; render(); } }, S.openAll ? "Collapse all" : "Expand all"),
          S.live ? h("span", { class: "live" }, "LIVE") : null,
          S.live ? h("label", { class: "mut" }, h("input", { type: "checkbox", checked: S.follow, onchange: function (ev) { S.follow = ev.target.checked; } }), " follow") : null,
          h("span", { class: "sp" }), (opts.actions || [])),
        h("div", { class: "row tags" }, KINDS.filter(function (k) { return counts[k]; }).map(function (k) {
          return h("button", { class: "chip " + (S.kinds.has(k) ? "acc" : "off"), title: "Show/hide " + KIND[k][0], onclick: function () { if (S.kinds.has(k)) S.kinds.delete(k); else S.kinds.add(k); S.i = 0; render(); } }, KIND[k][0] + " " + counts[k]);
        }), h("span", { class: "sp" }), h("span", { class: "mut" }, steps.length + " step(s) shown")),
        h("div", { class: "row" },
          h("button", { class: S.replay ? "on" : "", onclick: function () { S.replay = !S.replay; S.playing = false; clearInterval(S.timer); S.i = S.replay ? 0 : S.i; render(); } }, S.replay ? "Exit replay" : [icon("play"), " Replay"]),
          S.replay ? [
            h("button", { title: "First step", "aria-label": "First step", onclick: function () { go(0); } }, icon("first")),
            h("button", { title: "Previous step (←)", "aria-label": "Previous step", onclick: function () { go(S.i - 1); } }, icon("prev")),
            h("button", { class: S.playing ? "on" : "", title: "Play / pause (space)", "aria-label": S.playing ? "Pause" : "Play", onclick: function () { play(); } }, icon(S.playing ? "pause" : "play")),
            h("button", { title: "Next step (→)", "aria-label": "Next step", onclick: function () { go(S.i + 1); } }, icon("next")),
            h("button", { title: "Last step", "aria-label": "Last step", onclick: function () { go(rangeMax); } }, icon("last")),
            h("select", { "aria-label": "Replay speed", onchange: function (ev) { S.speed = Number(ev.target.value); if (S.playing) { play(); play(); } } }, [0.5, 1, 2, 4].map(function (v) { return h("option", { value: v, selected: v === S.speed }, v + "×"); })),
            h("input", { type: "range", min: 0, max: rangeMax, value: S.i, "aria-label": "Replay position", oninput: function (ev) { go(Number(ev.target.value)); } }),
            h("span", { class: "mut", id: "evk-pos" }, "step " + (steps.length ? S.i + 1 : 0) + " / " + steps.length)
          ] : null));
    }

    function rerenderKeepFocus() {
      var pos = (el.querySelector("input[type=search]") || {}).selectionStart;
      render();
      var inp = el.querySelector("input[type=search]");
      if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch { /* ignore */ } }
    }
    function go(i) { var n = visibleSteps().length; S.i = Math.max(0, Math.min(n - 1, i)); render(); }
    function play() {
      S.playing = !S.playing; clearInterval(S.timer);
      if (S.playing) {
        S.timer = setInterval(function () {
          var n = visibleSteps().length;
          if (S.i >= n - 1) { S.playing = false; clearInterval(S.timer); render(); return; }
          S.i++; render();
        }, 900 / S.speed);
      }
      render();
    }

    function card(s, t0, isCur) {
      var head = s.head, off = Date.parse(s.ts) - t0;
      if (head.kind === "usage" && s.events.length === 1)
        return h("div", { class: "st slim k-usage" }, h("div", { class: "hd" }, h("span", { class: "t" }, "+" + fmtMs(off)), h("span", null, head.title + (head.usage && head.usage.inputTokens != null ? " · in " + fmtN(head.usage.inputTokens) + " out " + fmtN(head.usage.outputTokens) : ""))));
      var open = S.openAll || S.open[s.key] === true || (S.open[s.key] === undefined && defaultOpen(s));
      var badges = [], lastAppr = {};
      s.events.forEach(function (e) { if (e.kind === "approval") lastAppr[e.approvalId] = e; });
      s.events.forEach(function (e) {
        if (e.kind === "decision") badges.push(h("span", { class: "badge " + ({ allow: "ok", granted: "acc", deny: "bad", "needs-approval": "warn" }[e.effect] || "") }, e.effect));
        if (e.kind === "approval" && lastAppr[e.approvalId] === e) badges.push(h("span", { class: "badge " + (e.status === "pending" ? "warn" : e.status === "rejected" ? "bad" : "ok") }, "approval " + e.status));
        if (e.kind === "tool_result") badges.push(h("span", { class: "badge " + (e.ok === false ? "bad" : "ok") }, e.ok === false ? "failed" : "ok"));
        if (e.kind === "skill") badges.push(h("span", { class: "badge acc" }, "skill " + e.skill));
        if (e.kind === "diff") badges.push(h("span", { class: "badge info" }, "± " + e.file));
      });
      var call = s.events.filter(function (e) { return e.kind === "tool_call"; })[0], res = s.events.filter(function (e) { return e.kind === "tool_result"; })[0];
      if (call && res) badges.push(h("span", { class: "badge" }, fmtMs(Date.parse(res.ts) - Date.parse(call.ts))));
      var cls = "st k-" + s.kind + (s.fail ? " fail" : "") + (s.blocked ? " blocked" : "") + (isCur ? " cur" : "") + (S.seen[s.key] === undefined && S.live ? " new" : "");
      S.seen[s.key] = 1;
      var node = h("div", { class: cls, "data-step": s.key },
        h("div", { class: "hd", onclick: function () { S.open[s.key] = !open; render(); } },
          h("span", { class: "t" }, "+" + fmtMs(off)),
          h("span", { class: "badge" }, KIND[s.kind][0]),
          h("span", { class: "ti" }, s.events.length > 1 && head.kind === "tool_call" ? head.title : head.title),
          badges, h("span", { class: "mut" }, open ? "▾" : "▸")),
        open ? h("div", { class: "bd" }, s.events.map(detail)) : null);
      return node;
    }
    function defaultOpen(s) {
      return s.fail || s.blocked || ["prompt", "text", "thinking", "result", "handoff", "diff", "review", "curation", "evolution"].indexOf(s.kind) >= 0;
    }

    function detail(e) {
      var parts = [];
      var wrap = function (label, body) { return h("div", { class: "sub" }, h("div", { class: "lbl" }, label), body); };
      switch (e.kind) {
        case "prompt": case "text": case "result": case "handoff": case "review": case "curation": case "evolution":
          if (e.text) parts.push(h("div", { class: "msg" }, e.text));
          if (e.kind === "handoff") parts.push(h("div", { class: "mut" }, [e.event, e.task && "task " + e.task, e.from && "from " + e.from, e.branch && "branch " + e.branch, e.by && "by " + e.by].filter(Boolean).join(" · ")));
          if (e.kind === "result" && e.usage) parts.push(h("div", { class: "mut" }, "cost " + usd(e.usage.usd) + (e.usage.kind ? " (" + e.usage.kind + ")" : "") + " · tokens in " + fmtN(e.usage.inputTokens) + " out " + fmtN(e.usage.outputTokens) + (e.data && e.data.turns != null ? " · " + e.data.turns + " turns" : "")));
          break;
        case "thinking":
          parts.push(e.text ? h("div", { class: "msg" }, e.text) : h("div", { class: "mut" }, "The host emitted a thinking block with no readable text, so there is nothing to show. EvolveKit never tries to recover hidden reasoning."));
          parts.push(h("div", { class: "mut" }, "Shown exactly as emitted by the host."));
          break;
        case "tool_call":
          parts.push(wrap("Input (redacted)", h("pre", null, pretty(e.input))));
          break;
        case "tool_result":
          parts.push(wrap("Output (redacted)" + (e.ok === false ? " — failed" : ""), h("pre", null, e.text || "(empty)")));
          break;
        case "decision":
          parts.push(wrap("Policy decision", kvList([
            ["Effect", e.effect], ["Matched rule", e.rule || (e.approvalClass ? "approval class: " + e.approvalClass : "(default policy)")], ["Reason", e.reason], ["Resource", e.resource], ["Approval", e.approvalId], ["Call was held for", e.waitedMs != null ? fmtMs(e.waitedMs) : null]
          ])));
          break;
        case "approval":
          parts.push(wrap("Approval " + e.approvalId, kvList([
            ["Status", e.status], ["Class", e.approvalClass], ["Resolved by", e.by], ["Waited", e.waitedMs != null ? fmtMs(e.waitedMs) : null], ["Note", e.note], ["Action", e.resource]
          ])));
          break;
        case "skill":
          parts.push(h("div", null, "Skill consulted: ", h("b", null, e.skill)));
          break;
        case "diff":
          parts.push(wrap("File change · " + e.file, diffView(e)));
          break;
        case "status":
          if (e.text) parts.push(h("div", { class: "msg mut" }, e.text));
          if (e.data) {
            var d = e.data;
            var list = function (label, arr) { return arr && arr.length ? h("div", null, h("span", { class: "lbl" }, label + " "), arr.map(function (x) { return h("span", { class: "badge", style: "margin:0 4px 4px 0" }, x); })) : null; };
            parts.push(list("tools", d.tools), list("skills available", d.skillsAvailable), list("mcp", d.mcpServers));
            if (d.model) parts.push(h("div", { class: "mut" }, "model " + d.model + (d.permissionMode ? " · permission mode " + d.permissionMode : "")));
          }
          break;
        default:
          parts.push(h("div", null, e.title));
      }
      return h("div", null, parts);
    }

    function diffView(e) {
      var d = e.diff;
      if (!d || !d.hunks || !d.hunks.length) return h("div", { class: "mut" }, "The host reported this change without its content.");
      var box = h("div", { class: "df" });
      d.hunks.forEach(function (hk, i) {
        if (d.hunks.length > 1) box.append(h("div", { class: "f" }, "change " + (i + 1)));
        (hk.old ? hk.old.split("\n") : []).forEach(function (l) { box.append(h("div", { class: "d" }, "- " + l)); });
        (hk.new ? hk.new.split("\n") : []).forEach(function (l) { box.append(h("div", { class: "a" }, "+ " + l)); });
      });
      return box;
    }

    function onKey(ev) {
      if (!S.replay || /INPUT|SELECT|TEXTAREA/.test((ev.target || {}).tagName || "")) return;
      if (ev.key === "ArrowRight") { go(S.i + 1); ev.preventDefault(); }
      else if (ev.key === "ArrowLeft") { go(S.i - 1); ev.preventDefault(); }
      else if (ev.key === " ") { play(); ev.preventDefault(); }
    }
    document.addEventListener("keydown", onKey);

    var api = {
      set: function (events, summary, live) { S.events = events; S.summary = summary; S.live = !!live; S.seen = {}; buildSteps(events).forEach(function (s) { S.seen[s.key] = 1; }); render(); },
      add: function (events, summary, live) {
        var have = {}; S.events.forEach(function (e) { have[e.id] = 1; });
        var fresh = events.filter(function (e) { return !have[e.id]; });
        S.events = S.events.concat(fresh).sort(function (a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : (a.seq || 0) - (b.seq || 0); });
        S.summary = summary || S.summary; S.live = !!live; render();
      },
      setLive: function (live) { S.live = !!live; render(); },
      destroy: function () { clearInterval(S.timer); document.removeEventListener("keydown", onKey); },
      state: S
    };
    if (opts.events) api.set(opts.events, opts.summary, opts.live); else render();
    return api;
  }
  g.EvkTrace = { mount: mount, KINDS: KINDS, css: CSS };
})(typeof window !== "undefined" ? window : this);
