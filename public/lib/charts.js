const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};
const text = (parent, x, y, s, attrs = {}) => {
  const t = el("text", { x, y, ...attrs }, parent);
  t.textContent = s;
  return t;
};
function ticks(min, max, count = 4) {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || raw;
  const out = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 1e-3; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}
const shortMoney = (n) => {
  const a = Math.abs(n);
  const s = a >= 1e3 ? `$${(a / 1e3).toFixed(a >= 1e4 || a % 1e3 === 0 ? 0 : 1)}k` : `$${Math.round(a)}`;
  return (n < 0 ? "-" : "") + s;
};
let tip;
function showTip(container, x, y, title, rows) {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "chart-tip";
    document.body.appendChild(tip);
  }
  tip.replaceChildren();
  const h = document.createElement("div");
  h.className = "tip-title";
  h.textContent = title;
  tip.appendChild(h);
  for (const r of rows) {
    const row = document.createElement("div");
    row.className = "tip-row" + (r.cls ? " " + r.cls : "");
    const v = document.createElement("strong");
    v.textContent = r.value;
    const l = document.createElement("span");
    l.textContent = r.label ?? "";
    row.append(v, l);
    tip.appendChild(row);
  }
  tip.hidden = false;
  const box = container.getBoundingClientRect();
  const w = tip.offsetWidth;
  const left = Math.min(Math.max(8, box.left + x - w / 2), window.innerWidth - w - 8);
  const top = box.top + window.scrollY + y - tip.offsetHeight - 12;
  tip.style.left = `${left + window.scrollX}px`;
  tip.style.top = `${Math.max(window.scrollY + 8, top)}px`;
}
function hideTip() {
  if (tip) tip.hidden = true;
}
function barChart(container, bars, opts = {}) {
  const W = container.clientWidth || 320;
  const rowH = 30;
  const labelW = Math.min(150, Math.round(W * 0.38));
  const valueW = 74;
  const H = bars.length * rowH + 4;
  const max = Math.max(1, ...bars.map((b) => b.value));
  const bw = (v) => Math.max(v > 0 ? 3 : 0, v / max * (W - labelW - valueW - 8));
  const svg = el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.label || "chart" });
  bars.forEach((b, i) => {
    const y = i * rowH + 2;
    const g = el("g", { class: "bar-row", tabindex: 0 }, svg);
    el("rect", { x: 0, y, width: W, height: rowH, fill: "transparent" }, g);
    const fit = Math.floor((labelW - 8) / 7.4);
    text(g, 0, y + rowH / 2 + 4, b.label.length > fit ? b.label.slice(0, fit - 1).trimEnd() + "\u2026" : b.label, { class: "cat" });
    el("rect", { x: labelW, y: y + 7, width: bw(b.value), height: rowH - 14, rx: 4, class: b.cls || "mark" }, g);
    text(g, labelW + bw(b.value) + 6, y + rowH / 2 + 4, b.valueLabel, { class: "val" });
    const show = () => showTip(container, labelW + bw(b.value) / 2, y + 6, b.label, b.rows || [{ value: b.valueLabel }]);
    g.addEventListener("pointerenter", show);
    g.addEventListener("pointerdown", show);
    g.addEventListener("focus", show);
    g.addEventListener("pointerleave", hideTip);
    g.addEventListener("blur", hideTip);
  });
  container.replaceChildren(svg);
}
function columnChart(container, cols, opts = {}) {
  const W = container.clientWidth || 320;
  const H = opts.height || 180;
  const pad = { l: 46, r: 8, t: 10, b: 24 };
  const hi = Math.max(1, opts.ref?.y || 0, ...cols.map((c) => c.value));
  const yt = ticks(0, hi, 3);
  const top = Math.max(hi, yt[yt.length - 1]);
  const slot = (W - pad.l - pad.r) / cols.length;
  const bw = Math.max(4, Math.min(36, slot - 4));
  const Y = (v) => pad.t + (1 - v / top) * (H - pad.t - pad.b);
  const svg = el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.label || "chart" });
  const id = "hatch" + Math.random().toString(36).slice(2, 8);
  const pat = el("pattern", { id, width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, el("defs", {}, svg));
  el("rect", { width: 6, height: 6, class: "hatch-bg" }, pat);
  el("line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "hatch-line" }, pat);
  for (const v of yt) {
    el("line", { x1: pad.l, x2: W - pad.r, y1: Y(v), y2: Y(v), class: v === 0 ? "axis" : "gridline" }, svg);
    text(svg, pad.l - 6, Y(v) + 4, shortMoney(v), { class: "tick", "text-anchor": "end" });
  }
  const every = Math.max(1, Math.ceil(cols.length / Math.floor((W - pad.l) / 40)));
  cols.forEach((c, i) => {
    const x = pad.l + i * slot + (slot - bw) / 2;
    const g = el("g", { class: "bar-row", tabindex: 0 }, svg);
    el("rect", { x: pad.l + i * slot, y: 0, width: slot, height: H, fill: "transparent" }, g);
    const h = Math.max(c.value > 0 ? 2 : 0, Y(0) - Y(c.value));
    const fill = c.estimate ? `fill:url(#${id})` : null;
    el("rect", { x, y: Y(0) - h, width: bw, height: h, rx: Math.min(4, bw / 2), class: c.estimate ? "mark est" : "mark", style: fill }, g);
    if (h > 4) el("rect", { x, y: Y(0) - Math.min(4, h / 2), width: bw, height: Math.min(4, h / 2), class: c.estimate ? "mark est" : "mark", style: fill }, g);
    if (i % every === 0) text(svg, x + bw / 2, H - 6, c.axis, { class: "tick", "text-anchor": "middle" });
    const show = () => showTip(container, x + bw / 2, Y(c.value), c.title, c.rows);
    g.addEventListener("pointerenter", show);
    g.addEventListener("pointerdown", show);
    g.addEventListener("focus", show);
    g.addEventListener("pointerleave", hideTip);
    g.addEventListener("blur", hideTip);
  });
  if (opts.ref) el("line", { x1: pad.l, x2: W - pad.r, y1: Y(opts.ref.y), y2: Y(opts.ref.y), class: "ref" }, svg);
  container.replaceChildren(svg);
}
const textWidth = (container, size) => {
  const ctx = document.createElement("canvas").getContext?.("2d");
  if (!ctx) return (s) => s.length * size * 0.55;
  ctx.font = `${size}px ${getComputedStyle(container).fontFamily}`;
  return (s) => ctx.measureText(s).width;
};
function timelineChart(container, rows, months, opts = {}) {
  const W = container.clientWidth || 320;
  const rowH = 30;
  const nameWidth = textWidth(container, 13);
  const labelW = Math.min(Math.round(W * 0.45), Math.ceil(Math.max(0, ...rows.map((r) => nameWidth(r.label)))) + 10);
  const fit = (s) => {
    if (nameWidth(s) <= labelW - 6) return s;
    let t = s;
    while (t.length > 1 && nameWidth(t + "\u2026") > labelW - 6) t = t.slice(0, -1);
    return t.trimEnd() + "\u2026";
  };
  const pad = { r: 10, b: 22 };
  const H = rows.length * rowH + pad.b;
  const n = Math.max(1, months.length);
  const X = (i) => labelW + i / n * (W - labelW - pad.r);
  const svg = el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.label || "chart" });
  const tickWidth = textWidth(container, 11);
  const widest = Math.max(0, ...months.map((m) => tickWidth(fmtMonth(toT(m + "-01")))));
  const every = Math.max(1, Math.ceil((widest * 1.5 + 10) / ((W - labelW - pad.r) / n)));
  let year = null;
  for (let i = 0; i < months.length; i += every) {
    const t = toT(months[i] + "-01");
    const s = months[i].slice(0, 4) === year ? fmtMon(t) : fmtMonth(t);
    year = months[i].slice(0, 4);
    el("line", { x1: X(i), x2: X(i), y1: 0, y2: H - pad.b, class: "gridline" }, svg);
    text(svg, X(i), H - 6, s, { class: "tick", "text-anchor": i === 0 ? "start" : X(i) + tickWidth(s) / 2 > W ? "end" : "middle" });
  }
  rows.forEach((r, k) => {
    const y = k * rowH;
    const g = el("g", { class: "bar-row", tabindex: 0 }, svg);
    el("rect", { x: 0, y, width: W, height: rowH, fill: "transparent" }, g);
    text(g, 0, y + rowH / 2 + 4, fit(r.label), { class: "cat" });
    const x1 = X(r.start);
    const x2 = Math.max(x1 + 4, X(r.end + 1) - 2);
    if (r.ghost) {
      const g1 = X(r.ghost.start);
      el("rect", { x: g1, y: y + 5, width: Math.max(g1 + 4, X(r.ghost.end + 1) - 2) - g1, height: rowH - 10, rx: 5, class: `mark ghost${opts.alt ? "" : " alt"}` }, g);
    }
    el("rect", { x: x1, y: y + 8, width: x2 - x1, height: rowH - 16, rx: 4, class: `mark${opts.alt ? " alt" : ""}` }, g);
    const show = () => showTip(container, (x1 + x2) / 2, y + 6, r.label, r.rows);
    g.addEventListener("pointerenter", show);
    g.addEventListener("pointerdown", show);
    g.addEventListener("focus", show);
    g.addEventListener("pointerleave", hideTip);
    g.addEventListener("blur", hideTip);
  });
  container.replaceChildren(svg);
}
const DAY = 864e5;
const toT = (s) => Date.parse(s + "T00:00:00Z");
const fmtDay = (t, withYear) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", ...withYear ? { year: "numeric" } : {}, timeZone: "UTC" });
const fmtMonth = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }).replace(" ", " \u2019");
const fmtMon = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
const money2 = (n) => (n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const store = { get: (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}, set: (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch {
  }
} };
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const fmtSpan = (a, b) => `${fmtDay(a, dayOf(a).slice(0, 4) !== dayOf(b).slice(0, 4))} \u2013 ${fmtDay(b, true)}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const signed = (n) => `${n > 0 ? "+" : "-"}${money2(Math.abs(n))}`;
const listMoves = (moves, max) => {
  const shown = moves.slice(0, max).map((x) => `${esc(x.name)} ${signed(x.change)}`);
  const rest = moves.length - shown.length;
  return rest ? `${shown.join(", ")} and ${rest} more` : shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown[0];
};
function chartWindow(days, now, earliest, latest) {
  const lo = days == null ? earliest : Math.max(now - days * DAY, earliest);
  const hi = days == null ? latest : lo + 2 * days * DAY;
  return { lo, hi, min: Math.min(0, earliest - lo), max: Math.max(0, latest - hi) };
}
function rangeChart(container, { id, actual, plan, alt = null, follow: chosen = "plan", today, ranges, goodWhen = "down", label = "chart", height = 210, why }) {
  const saved = store.get("range:" + id);
  let key = ranges.some((r) => r.key === saved) ? saved : ranges[0].key;
  let shift = 0;
  const now = toT(today);
  const act = actual.map((p) => ({ t: toT(p.date), y: p.y, kind: "actual" })).filter((p) => p.t <= now).sort((a, b) => a.t - b.t);
  const ahead = (pts) => pts.map((p) => ({ t: toT(p.date), y: p.y, kind: "plan" })).filter((p) => p.t >= now).sort((a, b) => a.t - b.t);
  const lines = { plan: ahead(plan), ...alt?.points?.length ? { alt: ahead(alt.points) } : {} };
  const current = act.length && act[act.length - 1].t === now ? act[act.length - 1].y : lines.plan[0]?.y ?? act[act.length - 1]?.y ?? 0;
  for (const pts of Object.values(lines)) if (pts[0]?.t === now) pts[0].y = current;
  else pts.unshift({ t: now, y: current, kind: "plan" });
  const follow = lines.alt && chosen === "alt" ? "alt" : "plan";
  const pln = lines[follow];
  const onPlan = () => follow === "alt" ? alt.says : "on plan";
  const arrow = (d, base) => {
    const good = goodWhen === "down" ? d < 0 : d > 0;
    const cls = Math.abs(d) < 5e-3 ? "muted" : good ? "pos" : "neg";
    const sign = d < -4e-3 ? "\u25BC" : d > 4e-3 ? "\u25B2" : "\u2022";
    const pctTxt = base ? ` (${Math.abs(d / base * 100).toFixed(1)}%)` : "";
    return `<span class="${cls}">${sign} ${money2(Math.abs(d))}${Math.abs(d) >= 5e-3 ? pctTxt : ""}</span>`;
  };
  const valueAt = (pts, t) => {
    if (!pts.length) return null;
    if (t <= pts[0].t) return pts[0].t === t ? pts[0].y : null;
    for (let i = 1; i < pts.length; i++) if (pts[i].t >= t) {
      const a = pts[i - 1], b = pts[i];
      return a.y + (b.y - a.y) * (t - a.t) / (b.t - a.t || 1);
    }
    return null;
  };
  const lineAt = (t) => t <= now ? act.filter((p) => p.t <= t).pop()?.y ?? null : valueAt(pln, t);
  const whyTxt = (m) => m?.moves.length ? `<div class="chg-why">${m.since ? `Since ${fmtDay(toT(m.since))}: ` : ""}${listMoves(m.moves, 3)}</div>` : "";
  const earliest = Math.min(act[0]?.t ?? now, now);
  const windowOf = () => {
    const r = ranges.find((x) => x.key === key);
    const w = chartWindow(r.days, now, earliest, Math.max(pln[pln.length - 1]?.t ?? now, now));
    return { r, lo: w.lo + shift, hi: w.hi + shift, min: w.min, max: w.max };
  };
  const scrollTo = (s) => {
    const w = windowOf();
    shift = Math.min(w.max, Math.max(w.min, s));
  };
  const header = () => {
    const { r, lo, hi } = windowOf();
    const back = shift ? ' <button type="button" class="back-today">Back to today</button>' : "";
    if (hi < now || lo > now) {
      const first = lo > now ? lo : Math.max(lo, act[0]?.t ?? lo);
      const a = lineAt(first), b = lineAt(hi);
      const span = `${lo > now ? `${onPlan()}, ` : ""}${fmtSpan(first, hi)}`;
      if (a == null || b == null) return `<div class="chg"><span class="muted">${span}</span>${back}</div>`;
      return `<div class="chg">${arrow(b - a, a)} <span class="muted">${span}</span>${back}</div>${why && first < now ? whyTxt(why(dayOf(first), dayOf(hi))) : ""}`;
    }
    const before = act.filter((p) => p.t < lo).pop();
    const pastStart = before ? { ...before, t: lo } : act.find((p) => p.t >= lo) || null;
    const P = pln.filter((p) => p.t <= hi);
    const endPlan = valueAt(pln, Math.min(hi, pln[pln.length - 1]?.t ?? now));
    const since = shift || !(before || r.days == null) ? "since " + fmtDay(pastStart?.t ?? now) : r.days == null ? "since " + fmtDay(pastStart?.t ?? now, true) : "past " + r.label.toLowerCase();
    const pastTxt = !pastStart || pastStart.t === now ? `<span class="muted">History starts ${fmtDay(act[0]?.t ?? now)}; a new point is added with each update.</span>` : `${arrow(current - pastStart.y, pastStart.y)} <span class="muted">${since}</span>`;
    const futTxt = endPlan == null || !P.length ? "" : `${arrow(endPlan - current, current)} <span class="muted">${onPlan()} by ${fmtDay(Math.min(hi, P[P.length - 1].t), r.days == null || r.days > 180)}</span>`;
    const moved = why && pastStart && pastStart.t !== now ? why(dayOf(before ? before.t : pastStart.t), today) : null;
    return `<div class="chg">${pastTxt}${futTxt ? "" : back}</div>${whyTxt(moved)}${futTxt ? `<div class="chg">${futTxt}${back}</div>` : ""}`;
  };
  let plot = null;
  let head = null;
  let cur = null;
  const renderPlot = () => {
    const { lo, hi } = windowOf();
    const inWindow = (p) => p.t >= lo && p.t <= hi;
    const A = act.filter(inWindow);
    const before = act.filter((p) => p.t < lo).pop();
    if (before && lo <= now) A.unshift({ ...before, t: lo, y: before.y });
    if (hi < now && A.length && A[A.length - 1].t < hi) A.push({ ...A[A.length - 1], t: hi });
    const P = pln.filter(inWindow);
    const planBefore = pln.filter((p) => p.t < lo).pop();
    if (planBefore) P.unshift({ ...planBefore, t: lo });
    const showToday = lo <= now && now <= hi;
    const W = plot.clientWidth || 320;
    const H = height;
    const pad = { l: 52, r: 12, t: 14, b: 24 };
    const ys = [...A, ...P].map((p) => p.y).concat(showToday || !(A.length + P.length) ? [current] : []);
    let ymin = Math.min(...ys), ymax = Math.max(...ys);
    const span = ymax - ymin || Math.max(50, Math.abs(ymax) * 0.01);
    ymin -= span * 0.12;
    ymax += span * 0.12;
    if (Math.min(...ys) >= 0) ymin = Math.max(0, ymin);
    const yt = ticks(ymin, ymax, 4).filter((v) => v >= ymin && v <= ymax);
    const stepV = yt.length > 1 ? yt[1] - yt[0] : 1;
    const yLabel = (v) => {
      if (Math.abs(v) < 1e3 || stepV < 100) return money2(v).replace(".00", "");
      const k = Math.abs(v) / 1e3;
      const dec = stepV >= 1e3 ? 0 : stepV >= 100 ? 1 : 2;
      return `${v < 0 ? "-" : ""}$${k.toFixed(dec)}k`;
    };
    const X = (t) => pad.l + (t - lo) / (hi - lo || 1) * (W - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - ymin) / (ymax - ymin || 1)) * (H - pad.t - pad.b);
    const svg = el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label });
    for (const v of yt) {
      el("line", { x1: pad.l, x2: W - pad.r, y1: Y(v), y2: Y(v), class: v === 0 ? "axis" : "gridline" }, svg);
      text(svg, pad.l - 6, Y(v) + 4, yLabel(v), { class: "tick", "text-anchor": "end" });
    }
    const spanDays = (hi - lo) / DAY;
    const step = spanDays <= 16 ? 2 : spanDays <= 70 ? 7 : null;
    let lastX = -Infinity;
    if (step) {
      for (let t = lo; t <= hi; t += step * DAY) {
        if (X(t) - lastX < 44) continue;
        text(svg, X(t), H - 6, fmtDay(t), { class: "tick", "text-anchor": "middle" });
        lastX = X(t);
      }
    } else {
      const d = new Date(lo);
      let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      for (; t <= hi; t = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 1, 1)) {
        if (X(t) - lastX < 48) continue;
        text(svg, X(t), H - 6, fmtMonth(t), { class: "tick", "text-anchor": "middle" });
        lastX = X(t);
      }
    }
    const band = el("rect", { y: pad.t, height: H - pad.t - pad.b, class: "span", visibility: "hidden" }, svg);
    const path = (pts) => pts.map((p, i) => i ? `H${X(p.t).toFixed(1)}V${Y(p.y).toFixed(1)}` : `M${X(p.t).toFixed(1)},${Y(p.y).toFixed(1)}`).join("");
    if (goodWhen === "up" && ymin < 0) el("rect", { x: pad.l, y: Y(0), width: W - pad.l - pad.r, height: Math.max(0, H - pad.b - Y(0)), class: "area-bad" }, svg);
    const other = lines[follow === "alt" ? "plan" : "alt"];
    const G = other ? other.filter(inWindow) : [];
    const otherBefore = other ? other.filter((p) => p.t < lo).pop() : null;
    if (otherBefore) G.unshift({ ...otherBefore, t: lo });
    if (G.length > 1) {
      const clip = el("clipPath", { id: `clip-${id}` }, el("defs", {}, svg));
      el("rect", { x: pad.l, y: pad.t, width: W - pad.l - pad.r, height: H - pad.t - pad.b }, clip);
      el("path", { d: path(G), class: `line plan ghost${follow === "alt" ? "" : " alt"}`, "clip-path": `url(#clip-${id})` }, svg);
    }
    if (P.length > 1) el("path", { d: path(P), class: `line plan${follow === "alt" ? " alt" : ""}` }, svg);
    if (A.length > 1) {
      el("path", { d: `${path(A)}L${X(A[A.length - 1].t)},${H - pad.b}L${X(A[0].t)},${H - pad.b}Z`, class: "area" }, svg);
      el("path", { d: path(A), class: "line" }, svg);
    }
    if (showToday) {
      el("line", { x1: X(now), x2: X(now), y1: pad.t - 6, y2: H - pad.b, class: "today" }, svg);
      text(svg, Math.min(X(now) + 4, W - pad.r - 30), pad.t + 2, "Today", { class: "tick today-label" });
      el("circle", { cx: X(now), cy: Y(current), r: 5, class: "dot" }, svg);
    }
    const cross = el("line", { y1: pad.t, y2: H - pad.b, class: "cross", visibility: "hidden" }, svg);
    const hdot = el("circle", { r: 5, class: "dot hover", visibility: "hidden" }, svg);
    const cross2 = el("line", { y1: pad.t, y2: H - pad.b, class: "cross", visibility: "hidden" }, svg);
    const hdot2 = el("circle", { r: 5, class: "dot hover", visibility: "hidden" }, svg);
    const all = [...A.filter((p) => p.t < now), ...showToday ? [{ t: now, y: current, kind: "today" }] : [], ...P.filter((p) => p.t > now)];
    const pointAt = (clientX) => {
      const box = svg.getBoundingClientRect();
      const t = lo + (clientX - box.left - pad.l) / (W - pad.l - pad.r) * (hi - lo);
      return all.reduce((m, q) => Math.abs(q.t - t) < Math.abs(m.t - t) ? q : m, all[0]);
    };
    const show = (n, on) => n.setAttribute("visibility", on ? "visible" : "hidden");
    const mark = (line, dot, p) => {
      line.setAttribute("x1", X(p.t));
      line.setAttribute("x2", X(p.t));
      show(line, true);
      dot.setAttribute("cx", X(p.t));
      dot.setAttribute("cy", Y(p.y));
      show(dot, true);
    };
    const clear = () => {
      for (const n of [cross, hdot, cross2, hdot2, band]) show(n, false);
      hideTip();
    };
    const movesRows = (from, to, title) => {
      const m = why(dayOf(from), dayOf(to));
      if (!m.moves.length) return [];
      return [
        { value: "", label: m.since ? `Since ${fmtDay(toT(m.since))}:` : title },
        ...m.moves.slice(0, 3).map((x) => ({ value: signed(x.change), label: x.name })),
        ...m.moves.length > 3 ? [{ value: "", label: `and ${m.moves.length - 3} more` }] : []
      ];
    };
    const showDay = (clientX) => {
      if (!all.length) return;
      const p = pointAt(clientX);
      for (const n of [cross2, hdot2, band]) show(n, false);
      mark(cross, hdot, p);
      const rows = [{ value: money2(p.y), label: p.kind === "plan" ? onPlan() : p.kind === "today" ? "today" : "actual", cls: p.y < 0 ? "neg" : "" }];
      if (p.kind !== "today") {
        const d = p.t < now ? current - p.y : p.y - current;
        rows.push({ value: `${d >= 0 ? "+" : "-"}${money2(Math.abs(d))}`, label: p.t < now ? "change from then to today" : "change from today" });
      }
      const prev = p.kind !== "plan" && act.filter((q) => q.t < p.t).pop();
      if (why && prev) rows.push(...movesRows(prev.t, p.t, `Since ${fmtDay(prev.t)}:`));
      showTip(plot, X(p.t), Y(p.y), fmtDay(p.t, true), rows);
    };
    const showSpan = (x1, x2) => {
      if (!all.length) return;
      const [a, b] = [pointAt(x1), pointAt(x2)].sort((m, n) => m.t - n.t);
      if (a.t === b.t) return showDay(x1);
      mark(cross, hdot, a);
      mark(cross2, hdot2, b);
      band.setAttribute("x", X(a.t));
      band.setAttribute("width", X(b.t) - X(a.t));
      show(band, true);
      const d = b.y - a.y;
      const days = Math.round((b.t - a.t) / DAY);
      const good = goodWhen === "down" ? d < 0 : d > 0;
      const when = (p) => `${fmtDay(p.t)}${p.kind === "plan" ? `, ${onPlan()}` : p.kind === "today" ? ", today" : ""}`;
      const rows = [
        { value: Math.abs(d) < 5e-3 ? money2(0) : signed(d), label: `over ${days} day${days === 1 ? "" : "s"}${a.y && Math.abs(d) >= 5e-3 ? ` (${Math.abs(d / a.y * 100).toFixed(1)}%)` : ""}`, cls: Math.abs(d) < 5e-3 ? "" : good ? "good" : "neg" },
        { value: money2(a.y), label: when(a) },
        { value: money2(b.y), label: when(b) },
        ...why && a.t < now ? movesRows(a.t, Math.min(b.t, now), "What moved it:") : []
      ];
      showTip(plot, (X(a.t) + X(b.t)) / 2, Math.min(Y(a.y), Y(b.y)), fmtSpan(a.t, b.t), rows);
    };
    const old = plot.querySelector("svg");
    if (old) old.replaceWith(svg);
    else plot.prepend(svg);
    cur = { lo, hi, width: W - pad.l - pad.r, showDay, showSpan, clear };
  };
  const render = () => {
    head.innerHTML = header();
    renderPlot();
  };
  const listen = () => {
    let mode = null;
    let sx = 0, sy = 0, from = 0, timer = null, frame = 0;
    const canScroll = () => {
      const w = windowOf();
      return w.max > w.min;
    };
    const scrollBy = (px) => {
      scrollTo(from - px * (cur.hi - cur.lo) / (cur.width || 1));
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        renderPlot();
      });
    };
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      render();
    };
    plot.addEventListener("touchstart", (ev) => {
      clearTimeout(timer);
      if (ev.touches.length > 1) {
        ev.preventDefault();
        mode = "pinch";
        cur.showSpan(ev.touches[0].clientX, ev.touches[1].clientX);
        return;
      }
      cur.clear();
      mode = null;
      sx = ev.touches[0].clientX;
      sy = ev.touches[0].clientY;
      from = shift;
      timer = setTimeout(() => {
        if (!mode) {
          mode = "hold";
          cur.showDay(sx);
        }
      }, 250);
    }, { passive: false });
    plot.addEventListener("touchmove", (ev) => {
      if (mode === "pinch") {
        if (ev.touches.length > 1) {
          ev.preventDefault();
          cur.showSpan(ev.touches[0].clientX, ev.touches[1].clientX);
        }
        return;
      }
      const t = ev.touches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (!mode) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        clearTimeout(timer);
        mode = Math.abs(dx) > Math.abs(dy) && canScroll() ? "pan" : "page";
      }
      if (mode === "pan") {
        ev.preventDefault();
        scrollBy(dx);
      } else if (mode === "hold") {
        ev.preventDefault();
        cur.showDay(t.clientX);
      }
    }, { passive: false });
    const end = (ev) => {
      if (mode === "pinch" && ev.touches.length === 1) {
        mode = "hold";
        cur.showDay(ev.touches[0].clientX);
        return;
      }
      if (ev.touches.length) return;
      clearTimeout(timer);
      if (mode === "pan") settle();
      if (mode === null && ev.type === "touchend") cur.showDay(sx);
      else cur.clear();
      mode = null;
    };
    plot.addEventListener("touchend", end);
    plot.addEventListener("touchcancel", end);
    plot.addEventListener("gesturestart", (ev) => ev.preventDefault());
    let drag = null;
    plot.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType !== "mouse" || ev.button !== 0) return;
      drag = { x: ev.clientX, span: ev.shiftKey, moved: false };
      from = shift;
      plot.setPointerCapture?.(ev.pointerId);
    });
    plot.addEventListener("pointermove", (ev) => {
      if (ev.pointerType !== "mouse") return;
      if (!drag) {
        cur.showDay(ev.clientX);
        return;
      }
      if (drag.span) {
        cur.showSpan(drag.x, ev.clientX);
        return;
      }
      if (!drag.moved && Math.abs(ev.clientX - drag.x) < 4 || !canScroll()) return;
      if (!drag.moved) {
        drag.moved = true;
        plot.classList.add("panning");
        cur.clear();
      }
      scrollBy(ev.clientX - drag.x);
    });
    const up = (ev) => {
      if (ev.pointerType !== "mouse" || !drag) return;
      const moved = drag.moved;
      drag = null;
      plot.classList.remove("panning");
      if (moved) settle();
    };
    plot.addEventListener("pointerup", up);
    plot.addEventListener("pointercancel", up);
    plot.addEventListener("pointerleave", (ev) => {
      if (ev.pointerType === "mouse" && !drag) cur.clear();
    });
    let wheelDone = null;
    plot.addEventListener("wheel", (ev) => {
      if (Math.abs(ev.deltaX) <= Math.abs(ev.deltaY) || !canScroll()) return;
      ev.preventDefault();
      from = shift;
      cur.clear();
      scrollBy(-ev.deltaX);
      clearTimeout(wheelDone);
      wheelDone = setTimeout(settle, 200);
    }, { passive: false });
  };
  const draw = () => {
    container.innerHTML = `
      <div class="seg ranges" role="tablist">${ranges.map((x) => `<button role="tab" class="${x.key === key ? "on" : ""}" data-k="${x.key}">${x.label}</button>`).join("")}</div>
      <div class="chg-box"></div>
      <div class="legend"><span><i class="lkey"></i>Actual</span>${lines.alt ? [["plan", "Plan"], ["alt", alt.label]].map(([k, l]) => `<span class="${k === follow ? "" : "faint"}"><i class="lkey dash${k === "alt" ? " alt" : ""}"></i>${esc(l)}</span>`).join("") : '<span><i class="lkey dash"></i>Plan</span>'}</div>
      <div class="plot"><div class="plot-touch"></div></div>`;
    container.querySelectorAll(".seg.ranges button").forEach((b) => {
      b.onclick = () => {
        key = b.dataset.k;
        shift = 0;
        store.set("range:" + id, key);
        hideTip();
        draw();
      };
    });
    head = container.querySelector(".chg-box");
    head.onclick = (ev) => {
      if (ev.target.closest(".back-today")) {
        shift = 0;
        hideTip();
        render();
      }
    };
    plot = container.querySelector(".plot");
    listen();
    render();
  };
  draw();
}
export {
  barChart,
  chartWindow,
  columnChart,
  hideTip,
  rangeChart,
  shortMoney,
  timelineChart
};
