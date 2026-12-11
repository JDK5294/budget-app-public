import {
  assemble,
  budget,
  totals,
  cashInBank,
  cashOutlook,
  unexpectedThisWeek,
  reminders,
  billMonthly,
  money,
  pct,
  monthLabel,
  dayLabel,
  addDays,
  daysBetween,
  parseDate,
  NOTIFY_KINDS,
  debtPlanDaily,
  cashPlanDaily,
  spendingWeek,
  paydayPlan,
  nextOccurrence,
  NOTIFY_TOPICS,
  PENDING_BUY,
  merchantKey,
  incomesOf,
  monthlyIncome,
  personData,
  compareMoney,
  weekStartOf,
  toUpdate,
  addMonths,
  debtMoves,
  fullPayData,
  planAhead,
  payoffOrder,
  monthByMonth,
  stepsDone
} from "./lib/plan.js";
import { rangeChart, barChart, columnChart, timelineChart, hideTip } from "./lib/charts.js";
import { KINDS, TX_FIELDS } from "./lib/schema.js";
import { openSheet } from "./lib/forms.js";
import { authScreen, createPasskey, passkeysWork } from "./lib/signin.js";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const localToday = () => (new Date()).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const acctName = (data2, id) => id === "_hidden" ? "Not shared with you" : data2.profile.accounts.find((a) => a.id === id)?.name ?? (id || "?");
const aprTag = (d) => d.aprSource === "estimate" ? '<span class="tag est">estimate</span>' : d.aprSource === "derived" ? '<span class="tag est">from interest</span>' : "";
const stat = (label, value, sub = "") => `<div class="stat"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
const monthShort = (ym) => {
  const d = parseDate(ym + "-01");
  const m = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return d.getUTCMonth() === 0 ? `${m} \u2019${String(d.getUTCFullYear()).slice(2)}` : m;
};
const dayShort = (s) => parseDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const clock = (iso) => {
  const d = new Date(iso);
  const t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === (new Date()).toDateString() ? t : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${t}`;
};
const fromName = (e) => acctName(data, e.account);
const ordinal = (n) => n === "last" ? "last day" : `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const payWhen = (i) => ({
  biweekly: () => `every other ${i.weekday}`,
  semimonthly: () => `on the ${(i.days || []).map(ordinal).join(" and ")}`,
  monthly: () => `on the ${ordinal((i.days || [])[0])}`
})[i.frequency]?.() || `every ${i.weekday}`;
const eventTags = (e) => `${e.autopay ? '<span class="tag">autopay</span>' : ""}${e.estimated ? '<span class="tag est">estimate</span>' : ""}`;
let data;
let payload;
let today;
let charts = [];
const chart = (id, draw, cls = "") => {
  charts.push([id, draw]);
  return `<div class="chart ${cls}" id="${id}"></div>`;
};
const household = () => payload?.household || { me: null, members: [] };
const together = () => household().members.length > 1;
const memberName = (id) => household().members.find((m) => m.id === id)?.name || "Someone";
let whose = (() => {
  try {
    return localStorage.getItem("whose") || "all";
  } catch {
    return "all";
  }
})();
const whoseNow = () => together() && household().members.some((m) => m.id === whose) ? whose : "all";
const whoseLabel = () => whoseNow() === "all" ? "" : whoseNow() === household().me.id ? "Your" : `${memberName(whoseNow())}\u2019s`;
const separateMoney = () => together() && data.profile.money === "separate";
const planPerson = () => whoseNow() === "all" ? household().me.id : whoseNow();
let planCache = null;
function plans() {
  const key = [today, whoseNow(), payload?.follow].join("|");
  if (planCache?.data === data && planCache.key === key) return planCache;
  const plan = separateMoney() ? personData(data, planPerson()) : data;
  const full = fullPayData(plan, today);
  const followFull = !!full && payload?.follow === "full";
  const runs = new Map();
  const run = (d) => !d ? null : runs.get(d) || runs.set(d, planAhead(d, today)).get(d);
  planCache = {
    data,
    key,
    plan,
    full,
    followFull,
    followed: followFull ? full : plan,
    other: followFull ? plan : full,
    ahead: () => run(followFull ? full : plan),
    otherAhead: () => run(followFull ? plan : full),
    run
  };
  return planCache;
}
const planData = () => plans().followed;
const planWord = () => plans().followFull ? "the full-pay plan" : "the plan";
const planLabel = () => !separateMoney() ? together() ? "Household" : "" : planPerson() === household().me.id ? "Your" : `${memberName(planPerson())}\u2019s`;
const shareTag = (e) => e.share != null && e.share < 0.999 ? `<span class="tag who">${e.share > 0.499 && e.share < 0.501 ? "half" : `${Math.round(e.share * 100)}%`} share</span>` : "";
function viewData() {
  const w2 = whoseNow();
  if (w2 === "all") return data;
  const keep = (r) => r._owner === w2 || r._owner === "joint";
  const accounts = data.profile.accounts.filter(keep);
  const debts = data.debts.filter(keep);
  const ids = new Set([...accounts, ...debts].map((x) => x.id));
  return {
    ...data,
    profile: { ...data.profile, accounts },
    debts,
    bills: data.bills.filter(keep),
    subscriptions: data.subscriptions.filter(keep),
    transactions: data.transactions.filter((t) => ids.has(t.account)),
    cardTx: data.cardTx.filter((t) => ids.has(t.target)),
    history: (payload.historyBy?.[w2] || []).map((h) => ({ date: h.date, debt: Number(h.debt), cash: Number(h.cash), ...h.parts ? { parts: h.parts } : {} }))
  };
}
function whoseBar() {
  if (!together()) return "";
  const me = household().me;
  const opts = [[me.id, "Mine"], ...household().members.filter((m) => m.id !== me.id).map((m) => [m.id, m.name]), ["all", "Combined"]];
  return `<div class="seg whose" role="group" aria-label="Whose numbers">${opts.map(([id, label]) => `<button class="${whoseNow() === id ? "on" : ""}" data-whose="${esc(id)}" aria-pressed="${whoseNow() === id}">${esc(label)}</button>`).join("")}</div>`;
}
function ownerTag(r) {
  if (!together() || !r._owner) return "";
  const me = household().me;
  const who = r._owner === "joint" ? "Joint" : r._owner === me.id ? "Mine" : memberName(r._owner);
  const seen = r._private === 1 ? " \xB7 only me" : r._private === 2 ? r._owner === me.id ? " \xB7 others see balance" : " \xB7 balance only" : "";
  return `<span class="tag who">${esc(who + seen)}</span>`;
}
const onlyTheirs = (r) => `<div class="muted small">Only ${esc(memberName(r._owner))} can change this.</div>`;
const notYetText = (r) => r.notYet?.length ? `Counts ${r.notYet.map((x) => `${x.amount < 0 ? "\u2212" : "+"}${money(Math.abs(x.amount))} ${esc(x.what)}`).join(", ")} (checked off; not in the bank\u2019s data yet)` : "";
const lateText = (e) => `${e.late === today ? "Due today" : `Was due ${dayLabel(e.late)}`} \xB7 ${e.autopay ? "hasn\u2019t come out yet" : "not paid yet"}`;
const lateHead = (list) => list.some((e) => e.late && e.late < today) ? "Due already, not out of the bank yet" : "Due today, not out of the bank yet";
function eventList(events, { showBalance = true } = {}) {
  let last = "";
  return `<div class="list">${events.map((e) => {
    const group = e.late ? "late" : e.date;
    const head = group !== last ? `<div class="list-date">${e.late ? lateHead(events) : dayLabel(e.date)}</div>` : "";
    last = group;
    return `${head}<div class="row ${e.short ? "short" : ""}">
      <div class="row-main"><div>${esc(e.name)}${eventTags(e)}</div><div class="muted small">${e.late ? `${esc(lateText(e))} \xB7 ` : ""}${e.lateIn ? `Was due ${esc(dayLabel(e.lateIn))} \xB7 not in yet \xB7 ` : ""}${esc(fromName(e))}</div></div>
      <div class="row-num"><div class="${e.amount < 0 ? "" : "pos"}">${e.amount < 0 ? "" : "+"}${money(e.amount)}</div>
      ${showBalance ? `<div class="small ${e.balance < 0 ? "neg" : "muted"}">${e.short ? "Short \xB7 " : ""}${money(e.balance)} after</div>` : ""}</div>
    </div>`;
  }).join("")}</div>`;
}
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const keyBytes = (s) => {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b + "=".repeat((4 - b.length % 4) % 4)), (c) => c.charCodeAt(0));
};
const post = (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}
async function turnOnPush() {
  if (await Notification.requestPermission() !== "granted") throw new Error("Notifications were not allowed. Turn them on in Settings \u2192 Notifications \u2192 Budget.");
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const { publicKey } = await fetch("/api/push/key").then((r) => r.json());
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await post("/api/push/subscribe", sub.toJSON());
}
async function turnOffPush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await post("/api/push/unsubscribe", { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
async function renderPush() {
  const els = document.querySelectorAll("[data-push]");
  if (!els.length) return;
  let html;
  let on = false;
  if (!pushSupported()) {
    html = isIOS() ? "To get notifications on iPhone, add this site to your Home Screen (Share \u2192 Add to Home Screen), then open it from there and come back here." : "This browser can't receive push notifications.";
  } else {
    on = !!await currentSubscription();
    html = on ? 'Notifications are <strong>on</strong> for this device. <div class="controls" style="margin-top:8px"><button data-act="test">Send a test</button><button data-act="off" class="ghost">Turn off</button></div>' : 'Notifications are off for this device. <div class="controls" style="margin-top:8px"><button data-act="on">Turn on notifications</button></div>';
  }
  for (const el of els) {
    const prompt = el.dataset.push === "prompt";
    el.hidden = prompt && on;
    el.innerHTML = `<h2>${prompt ? "Get reminders on this phone" : "This device"}</h2><p>${html}</p><p class="muted" data-msg></p>`;
    el.querySelectorAll("button").forEach((btn) => {
      btn.onclick = async () => {
        const msg = el.querySelector("[data-msg]");
        btn.disabled = true;
        try {
          if (btn.dataset.act === "on") await turnOnPush();
          if (btn.dataset.act === "off") await turnOffPush();
          if (btn.dataset.act === "test") {
            const r = await post("/api/push/test");
            msg.textContent = r.sent ? "Sent. It should arrive in a few seconds." : "Nothing was delivered. Try turning notifications off and on again.";
            btn.disabled = false;
            return;
          }
          renderPush();
        } catch (e) {
          msg.textContent = e.message;
          btn.disabled = false;
        }
      };
    });
  }
}
const timeLabel = (at) => {
  const [h, m] = at.split(":").map(Number);
  return `${(h + 11) % 12 + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const quarterHours = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String(i % 4 * 15).padStart(2, "0")}`);
async function renderSchedule() {
  const box = document.getElementById("schedule");
  if (!box) return;
  let schedule;
  try {
    const r = await fetch("/api/schedule");
    if (!r.ok) throw new Error(`status ${r.status}`);
    schedule = await r.json();
  } catch (e) {
    box.innerHTML = `<div class="alert bad">Couldn't load the notification schedule (${esc(e.message)}).</div>`;
    return;
  }
  const draw = (msg = "") => {
    box.innerHTML = `
      <h2>When to notify me</h2>
      <p class="muted">Eastern time. Each one only buzzes if there's something to say.</p>
      <div class="sched">${schedule.times.map((t, i) => `
        <div class="sched-row">
          <select data-i="${i}" data-f="at" aria-label="Time">${quarterHours.map((q) => `<option value="${q}" ${q === t.at ? "selected" : ""}>${timeLabel(q)}</option>`).join("")}</select>
          <select data-i="${i}" data-f="kind" aria-label="What to send">${Object.entries(NOTIFY_KINDS).map(([k, v]) => `<option value="${k}" ${k === t.kind ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>
          <button class="ghost" data-del="${i}" aria-label="Remove">Remove</button>
        </div>`).join("") || '<p class="muted">No notifications scheduled.</p>'}
      </div>
      <div class="controls">${schedule.times.length < 6 ? '<button class="ghost" id="sched-add">+ Add a time</button>' : ""}</div>
      <label class="field">Warn me about bills
        <select id="sched-days">${[-1, 0, 1, 2, 3, 5, 7, 10, 14].map((n) => `<option value="${n}" ${n === schedule.daysAhead ? "selected" : ""}>${n < 0 ? "Off: don\u2019t warn me about bills" : n === 0 ? "the day they\u2019re due" : `${n} day${n === 1 ? "" : "s"} ahead`}</option>`).join("")}</select>
      </label>
      <h2 style="margin-top:14px">What to notify me about</h2>
      <p class="muted small">Applies to the summary and bills-due notifications.</p>
      <div class="occ">${Object.entries(NOTIFY_TOPICS).map(([k, t]) => `<label class="occ-row"><input type="checkbox" data-topic="${k}" ${schedule.topics?.[k] ?? t.on ? "checked" : ""}><span>${esc(t.label)}</span></label>`).join("")}</div>
      <details class="sub"><summary>Pick individual bills</summary>
        <p class="muted small">Overrides the two bill switches above for just that bill.</p>
        <div class="occ">${[...data.debts.filter((d) => d.balance > 0 && d.dueDay != null), ...data.bills.filter((b) => !b.occasion && !b.fromVacation)].map((x) => {
      const def = schedule.topics?.[x.autopay ? "autopay" : "manual"] ?? NOTIFY_TOPICS[x.autopay ? "autopay" : "manual"].on;
      const v = schedule.items?.[x.id] ?? def;
      return `<label class="occ-row"><input type="checkbox" data-item="${esc(x.id)}" ${v ? "checked" : ""}><span>${esc(x.name)} <span class="muted small">${x.autopay ? "autopay" : "you pay"}</span></span></label>`;
    }).join("")}</div>
      </details>
      <h2 style="margin-top:14px">Occasion reminders</h2>
      <p class="muted small">A heads-up two weeks and one week before, with the day's first summary.</p>
      <div class="occ">${data.bills.filter((b) => b.occasion).map((b) => `<label class="occ-row"><input type="checkbox" data-occ="${esc(b.id)}" ${schedule.occasions?.[b.id] ? "checked" : ""}><span><strong>${esc(b.name)}</strong> <span class="muted small">${dayShort(nextOccurrence(b, today))} \xB7 ${money(b.amount)}</span></span></label>`).join("")}</div>
      <div class="controls" style="margin-top:10px"><button id="sched-save">Save</button></div>
      <p class="muted" id="sched-msg">${esc(msg)}</p>`;
    box.querySelectorAll("select[data-i]").forEach((s) => {
      s.onchange = () => {
        schedule.times[s.dataset.i][s.dataset.f] = s.value;
      };
    });
    box.querySelectorAll("[data-del]").forEach((b) => {
      b.onclick = () => {
        schedule.times.splice(Number(b.dataset.del), 1);
        draw();
      };
    });
    const add = document.getElementById("sched-add");
    if (add) add.onclick = () => {
      const free = quarterHours.find((q) => q >= "12:00" && !schedule.times.some((t) => t.at === q)) || "12:00";
      schedule.times.push({ at: free, kind: "due" });
      draw();
    };
    document.getElementById("sched-days").onchange = (e) => {
      schedule.daysAhead = Number(e.target.value);
    };
    box.querySelectorAll("[data-topic]").forEach((c) => {
      c.onchange = () => {
        schedule.topics = { ...schedule.topics || {}, [c.dataset.topic]: c.checked };
        draw();
      };
    });
    box.querySelectorAll("[data-item]").forEach((c) => {
      c.onchange = () => {
        const x = [...data.debts, ...data.bills].find((y) => y.id === c.dataset.item);
        const key = x?.autopay ? "autopay" : "manual";
        const def = schedule.topics?.[key] ?? NOTIFY_TOPICS[key].on;
        schedule.items = { ...schedule.items || {} };
        if (c.checked === def) delete schedule.items[c.dataset.item];
        else schedule.items[c.dataset.item] = c.checked;
      };
    });
    box.querySelectorAll("[data-occ]").forEach((c) => {
      c.onchange = () => {
        schedule.occasions = { ...schedule.occasions || {} };
        if (c.checked) schedule.occasions[c.dataset.occ] = true;
        else delete schedule.occasions[c.dataset.occ];
      };
    });
    document.getElementById("sched-save").onclick = async (e) => {
      e.target.disabled = true;
      try {
        const r = await fetch("/api/schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(schedule) });
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || `status ${r.status}`);
        schedule = body;
        draw(`Saved. ${schedule.times.length ? `Next: ${schedule.times.map((t) => timeLabel(t.at)).join(", ")}.` : "All scheduled notifications are off."}`);
      } catch (err) {
        draw(`Not saved: ${err.message}`);
      }
    };
  };
  draw();
}
let checks = {};
const checkAmount = (v) => v != null && typeof v === "object" ? v.amount : v;
const checkedOff = (date, key) => checkAmount(checks[date]?.[key]) != null;
const allChecked = (p) => stepsDone(p, checks[p.date]);
const homeStep = (date, key, todo, did, amount, rest) => {
  const saved = checkAmount(checks[date]?.[key]);
  if (saved == null) return `<div>${todo} <strong>${money(amount)}</strong> ${rest}</div>`;
  return `<div>\u2713 ${did} <strong>${money(saved)}</strong> ${rest}${Math.abs(saved - amount) >= 0.01 ? ` <span class="muted small">(${planWord()} now says ${money(amount)})</span>` : ""}</div>`;
};
const saveCheck = async (el, amount) => {
  const steps = [...new Set([...document.querySelectorAll(`.xfer.todo[data-date="${el.dataset.date}"]`)].map((x) => x.dataset.key))];
  const r = await fetch("/api/checks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date: el.dataset.date, key: el.dataset.key, amount, from: el.dataset.from || null, to: el.dataset.to || null, since: el.dataset.since || null, steps })
  });
  if (!r.ok) throw new Error();
  return r.json();
};
function paintChecks() {
  document.querySelectorAll(".xfer.todo").forEach((el) => {
    const saved = checkAmount(checks[el.dataset.date]?.[el.dataset.key]);
    const done = saved != null;
    el.classList.toggle("done", done);
    el.querySelector(".check").setAttribute("aria-pressed", String(done));
    const changed = done && Math.abs(saved - Number(el.dataset.amt)) >= 0.01;
    let note = el.querySelector(".changed");
    if (changed && !note) {
      note = document.createElement("div");
      note.className = "changed small";
      el.querySelector(".row-main").appendChild(note);
    }
    if (note) note.textContent = changed ? `Done at ${money(saved)}; ${planWord()} now says ${money(Number(el.dataset.amt))}.` : "";
  });
  document.querySelectorAll(".pd-progress").forEach((el) => {
    const steps = [...document.querySelectorAll(`.xfer.todo[data-date="${el.dataset.date}"]`)];
    const done = steps.filter((x) => x.classList.contains("done")).length;
    el.innerHTML = !steps.length ? "" : done === steps.length ? '<span class="tag ok">\u2713 Done</span>' : done ? `<span class="tag">${done} of ${steps.length} done</span>` : "";
  });
}
async function renderChecks() {
  if (!document.querySelector(".xfer.todo")) return;
  paintChecks();
  document.querySelectorAll(".xfer.todo .check").forEach((btn) => {
    btn.onclick = async (e) => {
      e.preventDefault();
      const el = btn.closest(".xfer");
      const { date, key } = el.dataset;
      const done = !el.classList.contains("done");
      const before = JSON.parse(JSON.stringify(checks));
      checks[date] ||= {};
      if (done) checks[date][key] = Number(el.dataset.amt);
      else delete checks[date][key];
      paintChecks();
      try {
        checks = await saveCheck(el, done ? Number(el.dataset.amt) : null);
      } catch {
        checks = before;
        alert("Couldn\u2019t save that. Check your connection and try again.");
        paintChecks();
        return;
      }
      await reload();
    };
  });
}
const levelNote = (u) => {
  const n = u.levelFrom.length;
  const bills = u.levelFrom.map((x, i) => `${monthShort(x.month)} ${money(x.amount)} (${i ? "" : "estimated "}${money(x.estimate)})`).join(", ");
  const ran = Math.round((u.levelFrom.reduce((s, x) => s + x.amount, 0) / u.levelFrom.reduce((s, x) => s + x.estimate, 0) - 1) * 100);
  const off = Math.round(Math.abs(u.level - 1) * 100);
  return `Real bills lately: ${bills}. ${Math.abs(ran) < 1 ? "About as estimated, so the months ahead stay as estimated." : `${n === 1 ? "It" : "They"} ran ${Math.abs(ran)}% ${ran < 0 ? "under" : "over"} the estimates, so the months ahead are planned ${off}% ${u.level < 1 ? "lower" : "higher"}${n < 3 ? ` (part of the way, until there are 3 real bills)` : ""}.`}`;
};
const afterThese = (parts) => parts.length < 2 ? `After these${parts.length ? ` and ${parts[0]}` : ""}` : `After these, ${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
const paidDown = (d) => {
  if (!d.start?.balance) return null;
  const paid = Math.round((d.start.balance - d.balance) * 100) / 100;
  return { paid, pct: Math.max(0, Math.min(100, paid / d.start.balance * 100)), start: d.start };
};
const paidDownBar = (pd, cls = "") => `<div class="paid ${cls}">
  <div class="paid-top"><span>${pd.paid >= 0 ? `<strong>${money(pd.paid)}</strong> paid down of ${money(pd.start.balance)}` : `<span class="neg">Up ${money(-pd.paid)}</span> from ${money(pd.start.balance)}`}</span><span>${Math.round(pd.pct)}%</span></div>
  <div class="bar thick"><span style="width:${pd.pct}%"></span></div>
  <div class="muted small">Since ${dayShort(pd.start.date)}${pd.pct >= 100 ? " \xB7 <strong>paid off</strong>" : ""}</div></div>`;
const loadPlaidScript = () => new Promise((resolve, reject) => {
  if (window.Plaid) return resolve(window.Plaid);
  const sc = document.createElement("script");
  sc.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
  sc.onload = () => resolve(window.Plaid);
  sc.onerror = () => reject(new Error("Couldn\u2019t load Plaid."));
  document.head.appendChild(sc);
});
const plaidPost = async (path, body) => {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `status ${r.status}`);
  return out;
};
const plaidMsg = (t) => {
  const el = document.getElementById("plaid-msg");
  if (el) el.textContent = t;
};
async function openPlaid({ item_id, resume } = {}) {
  try {
    plaidMsg("Opening\u2026");
    const Plaid = await loadPlaidScript();
    let token;
    if (resume) token = (() => {
      try {
        return localStorage.getItem("plaid:link_token");
      } catch {
        return null;
      }
    })();
    if (!token) {
      token = (await plaidPost("/api/plaid/link-token", item_id ? { item_id } : {})).link_token;
      try {
        localStorage.setItem("plaid:link_token", token);
      } catch {
      }
    }
    const handler = Plaid.create({
      token,
      receivedRedirectUri: resume ? location.href : void 0,
      onSuccess: async (public_token, meta) => {
        history.replaceState(null, "", "/#links");
        plaidMsg("Linked. Pulling balances and transactions\u2026");
        try {
          if (!item_id) await plaidPost("/api/plaid/exchange", { public_token, institution: meta.institution });
          else await plaidPost("/api/plaid/sync");
          await refresh({ quiet: true });
          plaidMsg("Done. Pick what each account is below.");
        } catch (e) {
          plaidMsg(`Linked, but the first pull failed: ${e.message}`);
        }
      },
      onExit: (err) => {
        if (resume) history.replaceState(null, "", "/#links");
        plaidMsg(err ? `Stopped: ${err.display_message || err.error_message || err.error_code}` : "");
      }
    });
    handler.open();
  } catch (e) {
    plaidMsg(e.message);
  }
}
function wireLinks() {
  const add = document.getElementById("plaid-link");
  if (!add) return;
  add.onclick = () => openPlaid();
  const sync = document.getElementById("plaid-sync");
  if (sync) sync.onclick = async () => {
    sync.disabled = true;
    plaidMsg("Refreshing\u2026");
    try {
      await plaidPost("/api/plaid/sync");
      await refresh({ quiet: true });
    } catch (e) {
      plaidMsg(e.message);
      sync.disabled = false;
    }
  };
  document.querySelectorAll("[data-fix]").forEach((b) => {
    b.onclick = () => openPlaid({ item_id: b.dataset.fix });
  });
  document.querySelectorAll("[data-remove]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Remove this link?")) return;
      try {
        await plaidPost("/api/plaid/remove", { item_id: b.dataset.remove });
        await refresh({ quiet: true });
      } catch (e) {
        plaidMsg(e.message);
      }
    };
  });
  document.querySelectorAll("[data-map]").forEach((sel) => {
    sel.onchange = async () => {
      try {
        await plaidPost("/api/plaid/map", { account_id: sel.dataset.map, target: sel.value || null });
        await refresh({ quiet: true });
      } catch (e) {
        plaidMsg(e.message);
      }
    };
  });
}
const inviteToken = () => (location.hash.match(/^#invite=([A-Za-z0-9_-]{10,200})$/) || [])[1] || null;
async function showSignIn() {
  data = null;
  payload = null;
  document.body.classList.add("signed-out");
  document.getElementById("back").hidden = true;
  await authScreen({
    invite: inviteToken(),
    onDone: async () => {
      history.replaceState(null, "", `${location.pathname}#overview`);
      document.body.classList.remove("signed-out");
      await refresh();
    }
  });
}
const faceIdCard = () => household().via === "access" && !household().hasPasskey && passkeysWork() ? `<div class="card"><h2>Set up Face ID for this app</h2>
      <p class="muted small">Sign in with Face ID instead of the Cloudflare login. Then you can turn that login off and invite your household (More \u2192 Household).</p>
      <div class="controls"><button data-do="add-passkey">Set up Face ID</button></div></div>` : "";
let lastInvite = null;
const inviteBox = (kind) => lastInvite?.kind === kind ? `<div class="invite-link">
    <input type="text" readonly value="${esc(lastInvite.url)}" aria-label="Invite link">
    <div class="controls"><button data-do="copy" data-text="${esc(lastInvite.url)}">Copy link</button>${navigator.share ? `<button class="ghost" data-do="share" data-text="${esc(lastInvite.url)}" data-share="${kind === "join" ? "Join our budget" : "Sign in to my budget on this device"}">Share\u2026</button>` : ""}</div>
    <p class="muted small">Works once, for ${lastInvite.days === 1 ? "one day" : `${lastInvite.days} days`}. ${kind === "join" ? "Send it in a text; they open it on their phone and set up Face ID." : "Open it on the other device."}</p></div>` : "";
async function renderHousehold() {
  const box = document.getElementById("household");
  if (!box) return;
  let h;
  try {
    h = await api("GET", "/api/household");
  } catch (e) {
    box.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`;
    return;
  }
  const isOwner = h.me.role === "owner";
  const how = { access: "the Cloudflare login", dev: "local testing", session: "a passkey" }[h.via] || "a passkey";
  box.innerHTML = `
    <div class="card"><h2>You</h2>
      <form class="invite-form"><input name="name" value="${esc(h.me.name)}" maxlength="40" aria-label="Your name" autocomplete="given-name"><button class="ghost" data-do="hh-name">Save</button></form>
      <p class="muted small">${isOwner ? "You set up this budget." : "You\u2019re part of this household."} Signed in with ${how}.</p></div>
    <div class="card"><h2>People</h2>
      <div class="list">${h.members.map((m) => `<div class="row"><div class="row-main"><div><strong>${esc(m.name)}</strong>${m.id === h.me.id ? ' <span class="tag">you</span>' : ""}</div>
        <div class="muted small">${m.role === "owner" ? "Set up the budget" : "Joined with an invite"}</div></div>
        <div class="row-num">${isOwner && m.id !== h.me.id ? `<button class="ghost small danger" data-do="hh-remove-member" data-id="${esc(m.id)}" data-name="${esc(m.name)}">Remove</button>` : ""}</div></div>`).join("")}</div>
      ${isOwner && h.members.length < h.max ? `<form class="invite-form"><input name="name" placeholder="Their name (optional)" maxlength="40"><button data-do="hh-invite">Invite</button></form>
        <p class="muted small">Invite your partner to share this budget. Each of you decides what the other sees: open any account, debt, bill or subscription and set \u201CWho sees it\u201D, and tap a transaction to hide it.</p>` : ""}
      ${h.via === "access" ? '<div class="alert warn small">The Cloudflare login is still in front of this site, so anyone you invite gets stopped there. Turn it off first (steps below).</div>' : ""}
      ${inviteBox("join")}</div>
    <div class="card"><h2>Your devices</h2>
      <div class="list">${h.devices.map((d) => `<div class="row"><div class="row-main"><div><strong>${esc(d.device)}</strong>${d.current ? ' <span class="tag ok">this one</span>' : ""}</div>
        <div class="muted small">Added ${dayShort(d.created.slice(0, 10))} \xB7 last used ${dayShort(d.lastUsed.slice(0, 10))}</div></div>
        <div class="row-num"><button class="ghost small" data-do="hh-remove-device" data-id="${esc(d.id)}" ${d.current ? 'data-current="1"' : ""}>Remove</button></div></div>`).join("") || '<p class="muted">No passkeys yet.</p>'}</div>
      <div class="controls">${passkeysWork() ? '<button class="ghost" data-do="add-passkey">Set up Face ID on this device</button>' : ""}<button class="ghost" data-do="hh-device-invite">Link another device</button></div>
      <p class="muted small">Passkeys sync through iCloud Keychain (or your Google account), so your other devices can usually just tap Sign in. \u201CLink another device\u201D makes a one-day link for one that can\u2019t.</p>
      ${inviteBox("device")}</div>
    ${h.invites.length ? `<div class="card"><h2>Open invites</h2><div class="list">${h.invites.map((i) => `<div class="row"><div class="row-main">
        <div>${i.kind === "device" ? `A new device for ${esc(i.name)}` : `Invite${i.name ? ` for ${esc(i.name)}` : ""}`}</div>
        <div class="muted small">Made ${dayShort(i.created.slice(0, 10))}${isOwner && i.by ? ` by ${esc(i.by)}` : ""}</div></div>
        <div class="row-num"><button class="ghost small" data-do="hh-cancel-invite" data-id="${esc(i.id)}">Cancel</button></div></div>`).join("")}</div></div>` : ""}
    ${h.via === "access" ? `<div class="card"><h2>Turning off the Cloudflare login</h2><ol class="steps">
        <li>${h.devices.length ? "<strong>Done:</strong> Face ID is set up." : "Set up Face ID on this device (above)."}</li>
        <li>In the Cloudflare dashboard: Zero Trust \u2192 Access \u2192 Applications \u2192 this app \u2192 Delete.</li>
        <li>Open the app again and tap Sign in.</li></ol>
        <p class="muted small">Until then both work.</p></div>` : ""}
    ${h.via === "session" ? '<div class="controls"><button class="ghost danger" data-do="sign-out">Sign out on this device</button></div>' : ""}`;
}
async function householdAction(act, el) {
  if (act === "copy") {
    await navigator.clipboard.writeText(el.dataset.text);
    flash("Copied.");
    return;
  }
  if (act === "share") {
    try {
      await navigator.share({ title: "Budget", text: el.dataset.share, url: el.dataset.text });
    } catch {
    }
    return;
  }
  if (act === "sign-out") {
    await api("POST", "/api/auth/logout", {});
    await showSignIn();
    return;
  }
  if (act === "hh-name") {
    await api("PUT", "/api/household/me", { name: el.closest("form").elements.name.value });
    flash("Saved.");
    await reload();
    return;
  }
  if (act === "hh-remove-member") {
    if (!confirm(`Remove ${el.dataset.name} from the household? What they shared becomes yours, what they kept private stays hidden, and they\u2019re signed out everywhere.`)) return;
    await api("DELETE", "/api/household/member", { id: el.dataset.id });
    await reload();
    return;
  }
  if (act === "hh-remove-device") {
    if (!confirm(el.dataset.current ? "Remove the passkey on this device? You\u2019ll be signed out here." : "Remove this passkey? That device gets signed out.")) return;
    await api("DELETE", "/api/household/device", { id: el.dataset.id });
    if (el.dataset.current && household().via === "session") {
      await showSignIn();
      return;
    }
  }
  if (act === "hh-invite" || act === "hh-device-invite") {
    const kind = act === "hh-invite" ? "join" : "device";
    lastInvite = { kind, ...await api("POST", "/api/household/invite", { kind, name: kind === "join" ? el.closest("form").elements.name.value : "" }) };
  }
  if (act === "hh-cancel-invite") await api("DELETE", "/api/household/invite", { id: el.dataset.id });
  await renderHousehold();
}
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body === void 0 ? {} : { "Content-Type": "application/json" }, body: body === void 0 ? void 0 : JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `Couldn\u2019t save (status ${r.status}).`);
  return out;
}
const reload = () => refresh({ quiet: true });
const refLists = (full = false) => {
  const ok = (x) => !full || !x._limited;
  const accounts = data.profile.accounts.filter(ok).map((a) => [a.id, a.name]);
  const debts = data.debts.filter(ok).map((d) => [d.id, d.name]);
  return { account: accounts, debt: debts, any: [...accounts, ...debts] };
};
const categories = () => [...new Set([...data.profile.categories || [], ...data.transactions.map((t) => t.category), ...data.bills.map((b) => b.category)])].filter(Boolean).sort();
const records = {
  income: () => payload.incomes || [],
  account: () => payload.accounts,
  debt: () => payload.debts,
  bill: () => payload.bills,
  sub: () => payload.subs,
  note: () => payload.notes,
  utility: () => Object.entries(payload.utilities).map(([id, u]) => ({ id, ...u }))
};
const aOrAn = (w2) => /^[aeiou]/i.test(w2) ? "an" : "a";
const defaults = (kind) => {
  const out = {};
  for (const f of KINDS[kind].fields) if (f.def !== void 0) out[f.k] = f.def === "today" ? today : f.def;
  return out;
};
const sheetCtx = (selfId) => ({ refs: refLists(), categories: categories(), selfId });
const hasVacationFund = () => incomesOf(data.profile).some((i) => i.vacation > 0);
const sheetFields = (kind, rec) => KINDS[kind].fields.filter((f) => !f.hidden && (f.needs !== "vacation" || hasVacationFund() || rec?.[f.k]));
function accessFields(kind, rec) {
  if (!together() || !["account", "debt", "bill", "sub", "note", "income"].includes(kind)) return [];
  const me = household().me;
  const theirs = rec && rec._owner !== "joint" && rec._owner !== me.id;
  const others = household().members.filter((m) => m.id !== me.id);
  const seeOptions = [[0, "Everyone in the household"], ...["account", "debt"].includes(kind) ? [[2, "Everyone sees the balance; only I see transactions"]] : [], [1, "Only me"]];
  return [
    theirs ? { k: "_owner", label: "Whose is it", readonly: true, show: (v) => memberName(v) } : { k: "_owner", label: kind === "income" ? "Whose pay is it" : "Whose is it", type: "select", options: [[me.id, `Mine (${me.name})`], ...others.map((m) => [m.id, m.name]), ...kind === "income" ? [] : [["joint", "Joint"]]] },
    // Pay is always seen by everyone in the household: the plans need it.
    ...kind === "income" ? [] : [{
      k: "_private",
      label: "Who sees it",
      type: "select",
      num: true,
      options: seeOptions,
      off: 0,
      when: (v) => v._owner === me.id,
      hint: kind === "account" || kind === "debt" ? "Private things are left out of the others\u2019 totals and plans." : ""
    }]
  ];
}
const defaultOwner = (kind) => household().me && kind !== "bill" ? household().me.id : "joint";
async function editRecord(kind, id) {
  const rec = records[kind]().find((r) => r.id === id);
  if (!rec) return;
  if (rec._limited) {
    flash(`Only ${memberName(rec._owner)} can change this.`, true);
    return;
  }
  const label = KINDS[kind].label.toLowerCase();
  await openSheet({
    ...sheetCtx(id),
    title: `Edit ${rec.name ? rec.name : label}`,
    intro: rec.link && (kind === "account" || kind === "debt") ? "Linked to your bank: the balance (and for cards the rate, minimum and due date) update by themselves." : "",
    fields: [...sheetFields(kind, rec), ...accessFields(kind, rec)],
    value: rec,
    onSave: async (v) => {
      await api("PUT", `/api/doc/${kind}/${id}`, v);
      await reload();
    },
    onDelete: async () => {
      await api("DELETE", `/api/doc/${kind}/${id}`);
      await reload();
    },
    deleteLabel: `Delete ${rec.name || `this ${label}`}`
  });
}
async function addRecord(kind, preset = {}, title) {
  const label = KINDS[kind].label.toLowerCase();
  await openSheet({
    ...sheetCtx(),
    title: title || `Add ${aOrAn(label)} ${label}`,
    fields: [...sheetFields(kind, preset), ...accessFields(kind, null)],
    value: { ...defaults(kind), _owner: defaultOwner(kind), _private: 0, ...preset },
    saveLabel: "Add",
    onSave: async (v) => {
      await api("POST", `/api/doc/${kind}`, { ...preset, ...v });
      await reload();
    }
  });
}
async function updateBalance(kind, id) {
  const rec = records[kind]().find((r) => r.id === id);
  if (!rec) return;
  const dateKey = kind === "debt" ? "balanceAsOf" : "asOf";
  await openSheet({
    title: `Update ${rec.name}`,
    intro: rec.link ? "This one is linked to your bank and updates by itself, so what you enter is replaced at the next refresh." : "",
    fields: [
      { k: "balance", label: kind === "debt" ? "Balance owed" : "Balance", type: "money", req: true },
      { k: dateKey, label: "As of", type: "date" },
      // (A card's statement also says the next minimum.)
      ...kind === "debt" && ["card", "heloc"].includes(rec.type) ? [{ k: "minimum", label: "Minimum payment due", type: "money", min: 0, nullable: true }] : []
    ],
    value: { balance: rec.balance, [dateKey]: today, minimum: rec.minimum },
    onSave: async (v) => {
      await api("PUT", `/api/doc/${kind}/${id}`, v);
      await reload();
    }
  });
}
async function enterBill(id, due) {
  const b = data.bills.find((x) => x.id === id);
  if (!b) return;
  const u = b.utility && payload.utilities[b.utility];
  await openSheet({
    title: `${b.name}, due ${dayShort(due)}`,
    intro: "The amount on the bill. The plans use it for this one (once it comes out, the bank\u2019s amount).",
    fields: [
      { k: "amount", label: "Bill amount", type: "money", req: true, min: 0 },
      // (A utility's bill says the usage too; the estimate's usage was last year's.)
      ...u ? [{ k: "usage", label: `Usage (${u.unit || "on the bill"}), if you like`, type: "number", min: 0, nullable: true }] : []
    ],
    value: {},
    onSave: async (v) => {
      if (u) {
        const m = addMonths(due.slice(0, 7), -(u.payMonthOffset || 0));
        await api("PUT", `/api/doc/utility/${b.utility}`, { months: { ...u.months, [m]: { ...u.months[m] || {}, amount: v.amount, actual: true, usage: v.usage ?? null } } });
      } else await api("PUT", `/api/doc/bill/${id}`, { billAmount: v.amount, billFor: due });
      await reload();
    }
  });
}
const andMore = (names, max) => names.length <= max ? names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
const toUpdateRows = (items) => items.map((x) => `<div class="row"><div class="row-main"><div><strong>${esc(x.name)}</strong></div>
  <div class="muted small">Due ${dayShort(x.due)} \xB7 ${x.kind === "bill" ? `planned at about ${money(x.amount)}` : `balance from ${dayShort(x.balanceAsOf)}; the new statement should be out`}</div></div>
  <div class="row-num">${x.kind === "bill" ? `<button class="ghost small" data-do="enter-bill" data-id="${esc(x.id)}" data-due="${esc(x.due)}">Enter the bill</button>` : `<button class="ghost small" data-balance="debt:${esc(x.id)}">Update</button>`}</div></div>`).join("");
async function editSettings(only, title = "Income & budget") {
  const fields = KINDS.settings.fields.filter((f) => only ? only.includes(f.k) : !f.hidden && (!f.household || together()));
  await openSheet({
    ...sheetCtx(),
    title,
    fields,
    value: payload.settings,
    onSave: async (v) => {
      await api("PUT", "/api/settings", v);
      await reload();
    }
  });
}
async function editMySpending() {
  const mine = personData(data, household().me.id).profile;
  await openSheet({
    ...sheetCtx(),
    refs: refLists(true),
    title: "Your spending money",
    intro: "Your pay covers this each week, along with your own bills and your share of the joint ones.",
    fields: [
      { k: "weeklyEveryday", label: "Spending money per week", type: "money", min: 0 },
      { k: "everydayAccount", label: "Kept in", type: "ref", to: "account", nullable: true }
    ],
    value: { weeklyEveryday: mine.weeklyEveryday, everydayAccount: mine.everydayAccount },
    onSave: async (v) => {
      await api("PUT", "/api/household/me", { budget: v });
      await reload();
    }
  });
}
function hideField() {
  if (!together()) return [];
  const others = household().members.filter((m) => m.id !== household().me.id).map((m) => m.name).join(" and ");
  return [{
    k: "_hide",
    label: `Hide it from ${others}`,
    type: "select",
    options: [["", "No"], ["private", "Show \u201CPrivate\u201D and the amount"], ["hidden", "Hide it completely"]],
    hint: "Private keeps the totals right. Hidden leaves it out of their numbers altogether."
  }];
}
async function editTx(id) {
  const t = payload.transactions.find((x) => x.id === id);
  if (!t || t.private) return;
  const bank = t.source === "plaid";
  const key = merchantKey(t.description);
  const fields = bank ? [
    { k: "about", label: "From your bank", readonly: true, show: () => `${t.description} \xB7 ${money(t.amount)} \xB7 ${dayLabel(t.date)}${t.pending ? " (pending)" : ""}${t.bankDate ? ` (${t.amount > 0 ? "when it showed up" : "when it was made"}; the bank dates it ${dayLabel(t.bankDate)})` : ""} \xB7 ${acctName(data, t.account)}` },
    ...TX_FIELDS.filter((f) => f.k === "category" || f.k === "note")
  ] : TX_FIELDS;
  await openSheet({
    ...sheetCtx(),
    refs: refLists(true),
    title: bank ? "Transaction" : "Edit transaction",
    fields: [...fields, ...hideField()],
    value: { ...t, _hide: t.hidden || "" },
    extra: key ? `<div class="field"><label class="check-row"><input type="checkbox" name="always"><span>Always put \u201C${esc(key)}\u201D in this category, including past ones</span></label></div>` : "",
    onSave: async (v, form) => {
      await api("PUT", `/api/tx/${id}`, v);
      if (form.elements.always?.checked) await api("POST", "/api/rules", { pattern: key, category: v.category, apply: true });
      await reload();
    },
    onDelete: bank ? null : async () => {
      await api("DELETE", `/api/tx/${id}`);
      await reload();
    },
    deleteLabel: "Delete this transaction"
  });
}
async function addTx() {
  await openSheet({
    ...sheetCtx(),
    refs: refLists(true),
    title: "Add a transaction",
    intro: "For cash, or an account that isn\u2019t linked to a bank. Money out is negative, like -12.50.",
    fields: [...TX_FIELDS, ...hideField()],
    value: { date: today, account: (({ account: a }) => a.some(([id]) => id === data.profile.everydayAccount) ? data.profile.everydayAccount : a[0]?.[0])(refLists(true)), category: "Other" },
    saveLabel: "Add",
    onSave: async (v) => {
      await api("POST", "/api/tx", v);
      await reload();
    }
  });
}
document.getElementById("view").addEventListener("click", async (e) => {
  const el = e.target.closest("[data-edit],[data-add],[data-tx],[data-balance],[data-do],[data-whose]");
  if (!el) return;
  e.preventDefault();
  try {
    if (el.dataset.whose) {
      whose = el.dataset.whose;
      try {
        localStorage.setItem("whose", whose);
      } catch {
      }
      render();
      return;
    }
    if (el.dataset.edit) {
      const [kind, id] = el.dataset.edit.split(":");
      await editRecord(kind, id);
    }
    if (el.dataset.add) await addRecord(el.dataset.add, el.dataset.preset ? JSON.parse(el.dataset.preset) : {}, el.dataset.title);
    if (el.dataset.tx) await editTx(el.dataset.tx);
    if (el.dataset.balance) {
      const [kind, id] = el.dataset.balance.split(":");
      await updateBalance(kind, id);
    }
    const act = el.dataset.do;
    if (act === "settings") await editSettings(el.dataset.only ? el.dataset.only.split(",") : null, el.dataset.title);
    if (act === "add-tx") await addTx();
    if (act === "toggle-note") {
      await api("PUT", `/api/doc/note/${el.dataset.id}`, { done: el.dataset.done !== "1" });
      await reload();
    }
    if (act === "del-rule") {
      await api("DELETE", "/api/rules", { pattern: el.dataset.pattern });
      await reload();
    }
    if (act === "add-rule") {
      const f = el.closest("form");
      const out = await api("POST", "/api/rules", { pattern: f.elements.pattern.value, category: f.elements.category.value, apply: f.elements.apply.checked });
      await reload();
      flash(`Rule saved${out.changed ? `; ${out.changed} past transaction${out.changed === 1 ? "" : "s"} moved` : ""}.`);
    }
    if (act === "not-a-bill") {
      await api("PUT", "/api/settings", { notBills: [...payload.settings.notBills || [], el.dataset.key] });
      await reload();
      flash("It won\u2019t be counted as a bill.");
    }
    if (act === "keep-found") {
      const f = data.bills.find((x) => x.id === el.dataset.id);
      if (f) await addRecord("bill", { name: f.name, amount: f.amount, dueDays: f.dueDays, everyMonths: 1, paidFrom: f.paidFrom, category: f.category, autopay: true }, "Add this bill");
    }
    if (act === "toggle-everyday") {
      const cur = new Set(payload.settings.everydayCategories || []);
      if (cur.has(el.dataset.cat)) cur.delete(el.dataset.cat);
      else cur.add(el.dataset.cat);
      await api("PUT", "/api/settings", { everydayCategories: [...cur] });
      await reload();
    }
    if (act === "add-category") {
      const name = el.closest("form").elements.newcat.value.trim();
      if (name) {
        await api("PUT", "/api/settings", { categories: [...payload.settings.categories || [], name] });
        await reload();
      }
    }
    if (act === "del-category") {
      await api("PUT", "/api/settings", { categories: (payload.settings.categories || []).filter((c) => c !== el.dataset.cat), everydayCategories: (payload.settings.everydayCategories || []).filter((c) => c !== el.dataset.cat) });
      await reload();
    }
    if (act === "my-spending") await editMySpending();
    if (act === "enter-bill") await enterBill(el.dataset.id, el.dataset.due);
    if (act === "skip-extra") {
      await api("POST", "/api/checks", { date: el.dataset.date, key: "skip-extras", skip: el.dataset.skip === "1" });
      await reload();
      flash(el.dataset.skip === "1" ? "Skipped: that extra payment goes to the emergency fund." : "The extra payment is back in the plan.");
    }
    if (act === "add-passkey") {
      el.disabled = true;
      try {
        await createPasskey({});
      } finally {
        el.disabled = false;
      }
      flash("Face ID is set up on this device.");
      await reload();
      renderHousehold();
    }
    if (act?.startsWith("hh-") || act === "copy" || act === "share" || act === "sign-out") await householdAction(act, el);
  } catch (x) {
    flash(x.message, true);
  }
});
document.getElementById("view").addEventListener("submit", (e) => e.preventDefault());
function flash(text, bad = false) {
  const el = document.createElement("div");
  el.className = `toast ${bad ? "bad" : ""}`;
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4e3);
}
const editBtn = (kind, id, label = "Edit") => `<button class="ghost small" data-edit="${kind}:${esc(id)}">${label}</button>`;
const addBtn = (kind, label, preset, title) => `<button class="ghost" data-add="${kind}"${preset ? ` data-preset="${esc(JSON.stringify(preset))}"` : ""}${title ? ` data-title="${esc(title)}"` : ""}>${label}</button>`;
const views = {
  overview() {
    const pd = planData();
    const P = plans();
    const ahead = P.ahead();
    const b = budget(pd);
    const vd = viewData();
    const t = totals(vd.debts);
    const r = reminders(pd, today);
    const cash = cashInBank(pd.profile);
    const upcoming = cashOutlook(pd, today, addDays(today, 14)).filter((e) => e.date >= today);
    const ef = pd.profile.emergencyFund;
    const next = payoffOrder(pd.debts)[0];
    const planned = whoseNow() === "all" && !separateMoney();
    const heroLabel = P.followFull ? "Debt-free with full pay" : planLabel() ? `${planLabel()} debt-free` : "Debt-free";
    const heroMonth = ahead.debtFree ? monthLabel(ahead.debtFree) : "Over 6 yrs";
    const nextGone = next && ahead.paidOff[next.id] ? monthLabel(ahead.paidOff[next.id]) : "in over 6 years";
    const debtSeries = {
      id: "debt",
      today,
      goodWhen: "down",
      label: "Total debt: actual and on plan",
      actual: vd.history.map((h) => ({ date: h.date, y: h.debt })),
      plan: planned ? debtPlanDaily(P.plan, today, P.run(P.plan)) : [],
      alt: planned && P.full ? { points: debtPlanDaily(P.full, today, P.run(P.full)), label: "Full pay", says: "with full pay" } : null,
      follow: P.followFull ? "alt" : "plan",
      ranges: [
        { key: "1w", label: "1W", days: 7 },
        { key: "1m", label: "1M", days: 30 },
        { key: "3m", label: "3M", days: 91 },
        { key: "6m", label: "6M", days: 182 },
        { key: "9m", label: "9M", days: 273 },
        { key: "1y", label: "1Y", days: 365 },
        { key: "all", label: "All", days: null }
      ],
      // Which cards and loans moved it (over the range, and on a day you tap).
      why: (from, to) => debtMoves(vd.history, vd.debts, today, from, to)
    };
    const sw = spendingWeek(pd, today);
    const unexpected = unexpectedThisWeek(pd, today);
    const swPct = sw.allowance ? Math.min(100, Math.max(0, sw.spent / sw.allowance * 100)) : 0;
    const firstPlan = paydayPlan(pd, today, 1);
    const np = firstPlan.paydays[0];
    const efHave = Math.round((np ? np.efHave : Math.max(0, firstPlan.before.cashAfter - (ef.buffer?.amount || 0))) * 100) / 100;
    const efPct = ef.target ? Math.max(0, Math.min(100, efHave / ef.target * 100)) : 100;
    const lateBills = upcoming.filter((e) => e.late);
    const nextBills = upcoming.filter((e) => (e.kind === "bill" || e.kind === "debt") && !e.late);
    const firstDay = nextBills[0]?.date;
    const dueFirst = nextBills.filter((e) => e.date === firstDay);
    const days = (d) => {
      const n = daysBetween(today, d);
      return n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
    };
    const stale = (data.links?.items || []).filter((i) => !i.others && (i.error || !i.syncedAt || Date.now() - Date.parse(i.bankAt || i.syncedAt) > (paidOffLogin(i) ? 7 * 24 : 26) * 36e5));
    const prep = toUpdate(data, today);
    return `
      ${faceIdCard()}
      ${stale.map((i) => `<a class="alert bad block" href="#links">${esc(i.institution)} ${i.error ? "stopped updating: it needs you to sign in again" : `hasn\u2019t sent anything new since ${esc(clock(i.bankAt || i.syncedAt))}`}. Tap to check it.</a>`).join("")}
      ${r.warnings.map((w2) => `<div class="alert bad">${esc(w2)}</div>`).join("")}
      ${prep.length ? `<a class="alert warn block" href="#todo">Update before ${prep.length === 1 ? "it\u2019s" : "they\u2019re"} due: ${andMore(prep.map((x) => esc(x.name.replace(/\s*\(.*\)$/, ""))), 3)}. Tap to enter ${prep.length === 1 ? "it" : "them"}.</a>` : ""}
      <div class="card today">
        <div class="label">Today \xB7 ${dayLabel(today)}</div>
        <a class="today-row" href="#spending">
          <div class="row-main"><div class="muted small">Spending money left</div>
            <div class="safe"><span class="big ${sw.left < 0 ? "neg" : ""}">${money(sw.left)}</span>
              ${sw.left > 0 ? `<span class="per-day"><strong>${money(Math.floor(sw.left / sw.daysLeft))}</strong>/day <span class="muted">for ${sw.daysLeft} day${sw.daysLeft === 1 ? "" : "s"}</span></span>` : ""}</div>
            <div class="bar"><span style="width:${swPct}%;${sw.left < 0 ? "background:var(--bad)" : ""}"></span></div>
            <div class="muted small">${money(sw.spent)} of ${money(sw.allowance)} used \xB7 new ${money(pd.profile.weeklyEveryday || 0)} ${sw.nextOn ? `expected ${dayLabel(sw.nextOn)}, ${days(sw.nextOn)} (paychecks have been coming in ${((n) => `${n} day${n === 1 ? "" : "s"}`)(daysBetween(sw.nextOn, addDays(sw.end, 1)))} early)` : `${days(addDays(sw.end, 1))}${sw.cameIn ? " (sooner if that paycheck comes early too)" : ""}`}${sw.left < 0 ? " \xB7 <strong>over</strong>" : sw.left > 5e-3 ? "; what\u2019s left then goes to debt" : ""}</div>
            ${sw.cameIn ? `<div class="muted small">This week started ${dayLabel(sw.cameIn)}, when the paycheck came in, so its ${money(sw.allowance)} covers the ${sw.nextOn ? `${daysBetween(sw.start, sw.nextOn)} days until the next one is expected` : `${daysBetween(sw.start, sw.end) + 1} days to the next payday`}.</div>` : ""}
            ${sw.held ? `<div class="muted small">Includes ${money(sw.held)} your bank is holding for purchases it hasn\u2019t listed yet (they\u2019re already out of your balance).</div>` : ""}
            ${sw.left < 0 ? `<div class="muted small">The ${money(-sw.left)} over comes out of the emergency fund; the next paydays put it back before any extra goes to debt.</div>` : ""}</div>
        </a>
        ${unexpected.total > 0 ? `<a class="today-row" href="#spending"><div class="row-main"><div class="muted small">Unexpected this week</div>
          <div><strong>${money(unexpected.total)}</strong> <span class="muted small">${unexpected.tx.slice(0, 3).map((t2) => esc(t2.description)).join(", ")}${unexpected.tx.length > 3 ? ` +${unexpected.tx.length - 3} more` : ""}</span></div>
          <div class="muted small">Not a bill or spending money: it comes out of the emergency fund, and the plan already counts it (the next paydays put it back before any extra goes to debt).</div></div><div class="row-num muted">\u203A</div></a>` : ""}
        ${lateBills.length ? `<a class="today-row" href="#paydays"><div class="row-main"><div class="muted small">${lateHead(lateBills)}</div>
          ${lateBills.map((e) => `<div><strong>${esc(e.name)}</strong> ${money(-e.amount)}${shareTag(e)} <span class="muted small">${e.late === today ? "due today" : `was due ${esc(dayShort(e.late))}`} from ${esc(acctName(data, e.account))}${e.autopay ? " \xB7 autopay" : ""}</span></div>`).join("")}</div><div class="row-num muted">\u203A</div></a>` : ""}
        ${dueFirst.length ? `<a class="today-row" href="#paydays"><div class="row-main"><div class="muted small">Next bill \xB7 ${dayLabel(firstDay)} (${days(firstDay)})</div>
          ${dueFirst.map((e) => `<div><strong>${esc(e.name)}</strong> ${money(-e.amount)}${shareTag(e)} <span class="muted small">from ${esc(acctName(data, e.account))}${e.autopay ? " \xB7 autopay" : ""}</span></div>`).join("")}</div><div class="row-num muted">\u203A</div></a>` : ""}
        ${pd.bills.filter((b2) => b2.occasion).map((b2) => ({ b: b2, d: nextOccurrence(b2, today) })).filter((x) => daysBetween(today, x.d) <= 30).sort((a, b2) => a.d.localeCompare(b2.d)).map(({ b: b2, d }) => `<a class="today-row" href="#paydays"><div class="row-main"><div class="muted small">Coming up \xB7 ${dayLabel(d)} (${days(d)})</div><div><strong>${esc(b2.name)}</strong> ${money(b2.amount)}${shareTag({ share: b2._share })} <span class="muted small">${b2.spentToward && b2.billFor === d ? `${money(b2.spentToward)} spent so far (filed as Occasions), ${money(b2.billAmount * (b2._share ?? 1))} left` : "set aside on the paydays before"}</span></div></div><div class="row-num muted">\u203A</div></a>`).join("")}
        ${np ? `<a class="today-row" href="#paydays"><div class="row-main"><div class="muted small">${np.wentBy ? `This week\u2019s payday \xB7 ${dayLabel(np.date)} \xB7 ${allChecked(np) ? "done" : "not done yet"}` : np.paidEarly ? `This week\u2019s paycheck came early \xB7 ${dayLabel(np.checks.find((c) => c.cameOn).cameOn)}` : np.late ? `Paycheck due ${dayLabel(np.date)} \xB7 not in yet` : np.cameIn ? "Payday today \xB7 the paycheck is in" : `Next payday \xB7 ${dayLabel(np.date)} (${days(np.date)})`}</div>
          ${np.moves.map((m) => homeStep(np.date, `move-${m.id}`, "Move", "Moved", m.total, `from ${esc(acctName(data, m.id))} to ${esc(acctName(data, np.keep.id))}`)).join("")}
          ${np.transfers.map((t2) => homeStep(np.date, `xfer-${t2.id}`, "Move", "Moved", t2.total, `to ${esc(acctName(data, t2.id))}`)).join("")}
          ${np.extras.map((x) => homeStep(np.date, `extra-${x.id}`, "Pay", "Paid", x.amount, `extra to ${esc(x.name)}`)).join("")}</div><div class="row-num muted">\u203A</div></a>` : ""}
      </div>
      <div class="card" data-push="prompt" hidden></div>
      ${whoseBar()}
      <div class="card hero">
        <div class="hero-top">
          <div><div class="label">${esc(heroLabel)}</div><div class="big">${heroMonth}</div></div>
          <div class="right"><div class="label">${whoseLabel() ? `${whoseLabel()} debt` : "Total debt"}</div><div class="big">${money(t.all)}</div></div>
        </div>
        ${chart("c-debt", (el) => rangeChart(el, debtSeries))}
        <p class="muted small">${next ? `Attacking <strong>${esc(next.name)}</strong> (${pct(next.apr)}), gone ${nextGone}${P.followFull ? " with full pay" : ""}. ` : ""}${planned ? P.full ? `Solid line is what happened, dashed is where you\u2019re headed ${P.followFull ? "with Full pay: full paychecks plus the vacation fund from today (the plan is the faint one)" : "on the plan (Full pay is the faint one)"}. Switch plans at the top.` : "Solid line is what happened, dashed is the plan." : separateMoney() ? "The line is what happened. With separate money each of you has your own plan (Paydays)." : "The line is what happened; the plan line shows under Combined."} Drag it sideways to scroll through time, hold for any day, or use two fingers for the days between them.</p>
      </div>
      <div class="grid">
        ${(() => {
      const efLine = `<div class="bar"><span style="width:${efPct}%"></span></div>${separateMoney() ? `${planLabel()} share: ` : ""}${efHave >= ef.target - 5e-3 ? `${money(ef.target)} emergency fund covered` : `Emergency fund ${money(Math.max(0, efHave))} of ${money(ef.target)}`}${np ? ` after ${dayShort(np.date)}\u2019s paycheck` : ""}`;
      const waiting = (pd.done || []).filter((x) => x.pending);
      const list = (accts) => (accts.map((a) => `${esc(a.name)} ${money(a.balance)}`).join(" \xB7 ") || "No accounts") + (waiting.length && accts.some((a) => a.notYet) ? `<br><span class="small">Counts what you checked off that the bank hasn\u2019t shown yet: ${waiting.map((x) => esc(x.label)).join(", ")}.</span>` : "");
      return whoseNow() === "all" && !separateMoney() ? stat("Cash in bank", money(cash), `${efLine}<br>${list(data.profile.accounts)}`) : stat(whoseLabel() ? `${whoseLabel()} cash` : "Cash in bank", money(cashInBank(vd.profile)), `${separateMoney() ? `${efLine}<br>` : ""}${list(vd.profile.accounts)}`);
    })()}
        ${stat("Extra each month", money(b.leftover), "For the emergency fund, then extra debt")}
      </div>
      <details class="card">
        <summary><h2>Next 14 days</h2></summary>
        ${eventList(upcoming)}
        <p><a href="#cashflow">See 90 days \u2192</a></p>
      </details>
      ${r.updates.length ? `<div class="card"><h2>Needs updating</h2><ul class="plain">${r.updates.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></div>` : ""}`;
  },
  cashflow() {
    const pd = planData();
    const to = addDays(today, 90);
    const ev = cashOutlook(pd, today, to).filter((e) => e.date >= today);
    const end = cashPlanDaily(pd, today, to);
    const shortDays = end.filter((p) => p.y < 0);
    const lowP = end.reduce((m, p) => p.y < m.y ? p : m, end[0] || { y: 0 });
    const low = { balance: lowP.y, date: lowP.date };
    const cashSeries = {
      id: "cash",
      today,
      goodWhen: "up",
      label: "Cash in the bank: actual and on plan",
      // With separate money the plan is one person's share of joint accounts, so it isn't drawn against
      // the actual balances.
      actual: separateMoney() ? [] : data.history.map((h) => ({ date: h.date, y: h.cash })),
      plan: end,
      ranges: [{ key: "1w", label: "1W", days: 7 }, { key: "1m", label: "1M", days: 30 }, { key: "3m", label: "3M", days: 90 }]
    };
    return `
      ${separateMoney() ? `${whoseBar()}<p class="muted small">${planLabel()} money: ${planPerson() === household().me.id ? "your" : "their"} accounts and ${planPerson() === household().me.id ? "your" : "their"} share of the joint ones.</p>` : ""}
      <div class="grid">
        ${stat("Lowest point", `<span class="${low.balance < 0 ? "neg" : ""}">${money(low.balance)}</span>`, low.date ? dayLabel(low.date) : "")}
        ${stat("Short days", shortDays.length ? `<span class="neg">${new Set(shortDays.map((e) => e.date)).size}</span>` : "0", shortDays.length ? `First ${dayLabel(shortDays[0].date)}` : "Never goes negative")}
        ${stat("In 90 days", money(end[end.length - 1]?.y ?? 0), "On plan, after spending money and extra debt payments")}
      </div>
      <div class="card">
        <div class="hero-top"><div><div class="label">Cash in the bank</div><div class="big">${money(cashInBank(pd.profile))}</div></div>
          <div class="right"><div class="label">Emergency fund goal</div><div class="big-ish">${money(pd.profile.emergencyFund.target)}</div></div></div>
        ${chart("c-cash", (el) => rangeChart(el, cashSeries))}
        <p class="muted small">All accounts together. ${separateMoney() ? "" : "The solid line is real: one point per update, from your actual account balances. "}The dashed plan follows the Paydays tab and assumes the full ${money(pd.profile.weeklyEveryday || 0)} spending money gets spent each week; spend less and ${separateMoney() ? "there\u2019s more" : "the real line ends up above the plan"}. Your emergency fund is this same money. Red means short.</p>
      </div>
      <div class="card">
        <h2>Every payment and paycheck</h2>
        <p class="muted small">With the spending money and the extra debt payments from the Paydays tab, so each balance is what\u2019s really left.</p>
        ${eventList(ev)}
      </div>`;
  },
  debts() {
    const vd = viewData();
    const ids = new Set(vd.debts.map((d) => d.id));
    const t = totals(vd.debts);
    const pd = planData();
    const P = plans();
    const followFull = P.followFull;
    const ahead = P.ahead();
    const other = P.otherAhead();
    const order = payoffOrder(pd.debts);
    const rank = Object.fromEntries(order.map((d, i) => [d.id, i + 1]));
    const rows = [...vd.debts].sort((a, b) => (rank[a.id] ?? 99) - (rank[b.id] ?? 99));
    const offMonth = (run, id) => run?.paidOff[id]?.slice(0, 7);
    const firstMonth = today.slice(0, 7);
    const lastMonth = order.flatMap((d) => [offMonth(ahead, d.id), offMonth(other, d.id)]).filter(Boolean).sort().pop() || firstMonth;
    const tlMonths = [];
    for (let m = firstMonth; m <= lastMonth; m = addMonths(m, 1)) tlMonths.push(m);
    const at = (m) => m && tlMonths.includes(m) ? tlMonths.indexOf(m) : tlMonths.length - 1;
    const when = (run, id) => offMonth(run, id) ? monthLabel(offMonth(run, id)) : "Not in 6 years";
    const tl = order.filter((d) => ids.has(d.id)).map((d) => ({
      label: d.name,
      start: 0,
      end: at(offMonth(ahead, d.id)),
      ...other ? { ghost: { start: 0, end: at(offMonth(other, d.id)) } } : {},
      rows: [
        { value: when(ahead, d.id), label: followFull ? "paid off with full pay" : "paid off" },
        ...other ? [{ value: when(other, d.id), label: followFull ? "on plan" : "with full pay" }] : [],
        { value: money(d.balance), label: "balance now" },
        { value: money(ahead.interest[d.id] || 0), label: "interest until then" }
      ]
    }));
    const table = monthByMonth(pd, ahead, today);
    return `
      ${whoseBar()}
      <div class="grid">
        ${stat(whoseLabel() ? `${whoseLabel()} debt` : "Total debt", money(t.all), `Cards ${money(t.cards)}`)}
        ${stat(followFull ? "Debt-free with full pay" : "Debt-free", ahead.debtFree ? monthLabel(ahead.debtFree) : "Over 6 yrs", `${order.length} debt${order.length === 1 ? "" : "s"} to go`)}
        ${stat("Interest to pay", money(ahead.totalInterest), followFull ? "With full pay" : "Following this plan")}
      </div>
      <div class="card"><h2>Paid down so far</h2>${(() => {
      const ds = vd.debts.filter((d) => d.start?.balance);
      if (!ds.length) return '<p class="muted">Nothing to show yet.</p>';
      const start = ds.reduce((x, d) => x + d.start.balance, 0);
      const now = ds.reduce((x, d) => x + d.balance, 0);
      return paidDownBar({ paid: Math.round((start - now) * 100) / 100, pct: Math.max(0, Math.min(100, (start - now) / start * 100)), start: { balance: start, date: ds.map((d) => d.start.date).sort()[0] } }, "total");
    })()}
      </div>
      <div class="card">
        <h2>When each debt is gone</h2>
        ${chart("c-timeline", (el) => timelineChart(el, tl, tlMonths, { label: followFull ? "Payoff timeline with full pay" : "Payoff timeline", alt: followFull }))}
        ${other ? `<div class="legend">${[["plan", "Plan"], ["alt", "Full pay"]].map(([k, l]) => `<span class="${k === "alt" === followFull ? "" : "faint"}"><i class="key${k === "alt" ? " alt" : ""}"></i>${l}</span>`).join("")}</div>` : ""}
        <p class="muted small">${followFull ? "Highest interest first, with full paychecks plus the vacation fund from today and the same budget; each payoff rolls into the next. Faint: the plan." : `Highest interest first. About ${money(budget(pd).pool)} a month goes to the emergency fund and debts; each payoff rolls into the next.${other ? " Faint: with full pay." : ""}`}</p>
      </div>
      <div class="debt-cards">
      ${rows.map((d) => {
      const r = rank[d.id];
      const off = ahead.paidOff[d.id];
      const usedPct = d.limit && d.balance ? Math.round(d.balance / d.limit * 100) : null;
      return `<div class="card debt">
          <div class="debt-head">
            <div>${r ? `<span class="rank">${r}</span>` : ""}<strong>${esc(d.name)}</strong>${ownerTag(d)}<div class="muted small">${esc(d.lender)}</div></div>
            <div class="right"><div class="big-ish">${money(d.balance)}</div><div class="muted small">${d.live ? '<span class="tag ok">live</span> ' : ""}as of ${d.balanceAsOf ? dayShort(d.balanceAsOf) : "\u2014"}</div>
              ${d.paidSince ? `<div class="muted small">less ${money(d.paidSince.reduce((s, x) => s + x.amount, 0))} paid since${d.interestSince ? `, plus ${money(d.interestSince)} interest` : ""}</div>` : ""}
              ${d.notYet ? `<div class="muted small">less ${money(-d.notYet.reduce((s, x) => s + x.amount, 0))} you paid, not in the bank\u2019s data yet</div>` : ""}</div>
          </div>
          ${d._limited ? onlyTheirs(d) : `<div class="card-actions">${d.live ? "" : `<button class="ghost small" data-balance="debt:${esc(d.id)}">Update balance</button>`}${editBtn("debt", d.id)}</div>`}
          <div class="facts">
            <div><span class="muted">APR</span> ${pct(d.apr)}${aprTag(d)}</div>
            <div><span class="muted">Paying</span> ${d.balance > 0 ? money(d.payment) : "\u2014"}</div>
            <div><span class="muted">Minimum</span> ${d.minimum != null ? money(d.minimum) : '<span class="tag est">unknown</span>'}</div>
            <div><span class="muted">Due</span> ${d.dueDay == null ? "\u2014" : d.dueDay === "last" ? "last day" : d.dueDay}${d.dueDayEstimated ? '<span class="tag est">est.</span>' : ""}${d.autopay ? '<span class="tag">autopay</span>' : ""}${d.paidOn ? `<span class="tag ok">paid ${dayShort(Object.values(d.paidOn)[0].date)}</span>` : ""}${d.late ? `<span class="tag est">${dayShort(d.late[0].date)} payment ${d.autopay ? "not out yet" : "not paid yet"}</span>` : ""}</div>
            <div><span class="muted">From</span> ${esc(d.paidFrom ? acctName(data, d.paidFrom) : "?")}</div>
            <div><span class="muted">Paid off${followFull && d.balance > 0 ? " with full pay" : ""}</span> ${d.balance > 0 ? off ? monthLabel(off) : "\u2014" : '<span class="tag ok">$0</span>'}</div>
          </div>
          ${paidDown(d) ? paidDownBar(paidDown(d)) : ""}
          ${usedPct != null ? `<div class="small muted">${usedPct}% of ${money(d.limit)} limit used${usedPct > 30 ? ' <span class="tag bad">over 30%</span>' : ""}</div><div class="bar"><span style="width:${Math.min(100, usedPct)}%"></span></div>` : ""}
          ${d.balance > 0 && d.promos ? d.promos.map((pr) => `<div class="alert warn small">${money(pr.amount)} promo: pay in full by ${dayShort(pr.deadline)}, ${pr.deadline.slice(0, 4)} or ${money(pr.deferredInterest)}+ back interest${off && off <= pr.deadline ? ` \xB7 ${followFull ? "full pay" : "plan"} clears it ${monthLabel(off)}` : ` \xB7 <strong>${followFull ? "full pay" : "plan"} does not clear it in time</strong>`}</div>`).join("") : ""}
          ${(() => {
        const tx = (data.cardTx || []).filter((t2) => t2.target === d.id).slice(0, 5);
        return tx.length ? `<details class="notes"><summary>Recent activity</summary><div class="list">${tx.map((t2) => `<div class="row"><div class="row-main"><div>${esc(t2.name)}${t2.pending ? '<span class="tag">pending</span>' : ""}</div><div class="muted small">${dayLabel(t2.date)}</div></div><div class="row-num ${t2.amount > 0 ? "pos" : ""}">${t2.amount > 0 ? "+" : ""}${money(t2.amount)}</div></div>`).join("")}</div></details>` : "";
      })()}
          ${d.notes ? `<details class="notes"><summary>Details</summary><p class="muted small">${esc(d.notes)}</p></details>` : ""}
        </div>`;
    }).join("")}
      </div>
      <div class="controls">${addBtn("debt", "+ Add a debt")}</div>
      <details class="card">
        <summary><h2>Month by month${followFull ? " with full pay" : ""}</h2></summary>
        <p class="muted small">What\u2019s left at the end of each month${followFull ? " with full pay" : " on the plan"}, and the emergency fund after that month\u2019s last payday.</p>
        <div class="scroll"><table><thead><tr><th>Month</th>${order.map((d) => `<th class="num">${esc(d.name)}</th>`).join("")}<th class="num">Total left</th><th class="num">Emergency fund</th></tr></thead><tbody>
        ${table.map((m) => `<tr><td>${monthLabel(m.month)}</td>${order.map((d) => `<td class="num">${m.balances[d.id] > 5e-3 ? money(m.balances[d.id]) : m.paid[d.id] ? '<span class="tag ok">paid off</span>' : ""}</td>`).join("")}<td class="num">${money(m.total)}</td><td class="num">${money(m.ef)}</td></tr>`).join("")}
        </tbody></table></div>
      </details>`;
  },
  spending() {
    const vd = viewData();
    const weekly = planData().profile.weeklyEveryday || 0;
    const months = [...new Set(vd.transactions.map((t) => t.date.slice(0, 7)))].sort().reverse();
    const sel = location.hash.split("/")[1] || "last30";
    const q = decodeURIComponent(location.hash.split("/")[2] || "");
    const days = { last30: 30, last90: 90 }[sel];
    const latest = vd.transactions.reduce((m, t) => t.date > m ? t.date : m, today);
    const from = days ? addDays(today, -days + 1) : sel + "-01";
    const to = days ? latest : sel + "-31";
    const tx = vd.transactions.filter((t) => t.date >= from && t.date <= to);
    const real = tx.filter((t) => t.category !== "Transfer");
    const income = real.filter((t) => t.amount > 0 && t.category === "Income").reduce((s, t) => s + t.amount, 0);
    const cats = {};
    for (const t of real) if (t.category !== "Income") cats[t.category] = (cats[t.category] || 0) - t.amount;
    const nowWeek = from <= today && today <= to ? spendingWeek(vd, today) : null;
    const HELD = "Held, not listed yet";
    if (nowWeek?.held) cats[HELD] = nowWeek.held;
    const spent = Object.values(cats).reduce((s, v) => s + v, 0);
    const slushCats = new Set([...data.profile.everydayCategories || [], "Private", PENDING_BUY, HELD, ...(data.profile.envelopes || []).map((v) => v.category)]);
    const slush = Object.entries(cats).filter(([c]) => slushCats.has(c)).reduce((s, [, v]) => s + v, 0);
    const other = spent - slush;
    const shown = q ? tx.filter((t) => (t.description + " " + t.category).toLowerCase().includes(q.toLowerCase())) : tx;
    const weeks = new Map();
    const weekOf = new Map();
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const wk = spendingWeek(vd, d).start;
      weekOf.set(d, wk);
      if (!weeks.has(wk)) weeks.set(wk, { total: 0, cats: {} });
    }
    if (nowWeek?.held && weeks.has(nowWeek.start)) Object.assign(weeks.get(nowWeek.start), { total: nowWeek.held, cats: { [HELD]: nowWeek.held } });
    for (const t of real) {
      if (t.category === "Income" || !slushCats.has(t.category)) continue;
      const w2 = weeks.get(weekOf.get(t.date));
      if (!w2) continue;
      w2.total -= t.amount;
      w2.cats[t.category] = (w2.cats[t.category] || 0) - t.amount;
    }
    const cols = [...weeks].map(([wk, w2]) => ({
      axis: dayShort(wk),
      value: Math.max(0, w2.total),
      title: `Week of ${dayShort(wk)}`,
      rows: [{ value: money(w2.total), label: "spent" }, ...Object.entries(w2.cats).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, v]) => ({ value: money(v), label: c }))]
    }));
    const barsFor = (keep) => Object.entries(cats).filter(([c, v]) => v > 0 && keep(c)).sort((a, b) => b[1] - a[1]).map(([c, v]) => ({
      label: c,
      value: v,
      valueLabel: money(v),
      rows: [{ value: money(v), label: `${Math.round(v / spent * 100)}% of everything out` }, { value: String(real.filter((t) => t.category === c).length), label: "transactions" }]
    }));
    const slushBars = barsFor((c) => slushCats.has(c));
    const otherBars = barsFor((c) => !slushCats.has(c));
    const weekCount = Math.max(1, Math.round((daysBetween(from, to > today ? today : to) + 1) / 7));
    let last = "";
    return `
      ${whoseBar()}
      <div class="controls">
        <select id="month" aria-label="Date range">
          <option value="last30" ${sel === "last30" ? "selected" : ""}>Last 30 days</option>
          <option value="last90" ${sel === "last90" ? "selected" : ""}>Last 90 days</option>
          ${months.map((m) => `<option value="${m}" ${sel === m ? "selected" : ""}>${monthLabel(m)}</option>`).join("")}
        </select>
        <input type="search" id="q" placeholder="Search transactions" value="${esc(q)}">
        <button class="ghost" data-do="add-tx">+ Add</button>
      </div>
      <div class="grid">
        ${stat("Came in", money(income))}
        ${stat("Spending money", money(slush), `About ${money(Math.round(slush / weekCount))} a week vs ${money(weekly)} budget`)}
        ${stat("Bills & payments", money(other), "Bills, debt, one-offs. Transfers between your accounts aren\u2019t counted")}
        ${stat("Difference", `<span class="${income - spent < 0 ? "neg" : "pos"}">${money(income - spent)}</span>`, "Came in minus everything out")}
      </div>
      ${cols.length > 1 ? `<div class="card"><h2>Spending money by week</h2><p class="muted small">Dashed line: ${money(weekly)} a week budget.</p>${chart("c-weeks", (el) => columnChart(el, cols, { label: "Spending money by week", ref: { y: weekly } }))}</div>` : ""}
      <div class="card"><h2>Spending money \xB7 ${money(slush)}</h2>${slushBars.length ? chart("c-cats", (el) => barChart(el, slushBars, { label: "Spending money by category" })) : '<p class="muted">None in this range.</p>'}</div>
      <div class="card"><h2>Bills & payments \xB7 ${money(other)}</h2>${otherBars.length ? chart("c-cats2", (el) => barChart(el, otherBars, { label: "Bills and payments by category" })) : '<p class="muted">None in this range.</p>'}</div>
      <div class="card"><h2>Transactions (${shown.length})</h2>
        <p class="muted small">Tap one to change its category or add a note.</p>
        <div class="list">${shown.map((t) => {
      const head = t.date !== last ? `<div class="list-date">${dayLabel(t.date)}</div>` : "";
      last = t.date;
      const hid = t.private ? '<span class="tag who">private</span>' : t.hidden === "private" ? '<span class="tag who">others see \u201CPrivate\u201D</span>' : t.hidden === "hidden" ? '<span class="tag who">hidden from others</span>' : "";
      return `${head}<div class="row ${t.private ? "" : "tap"}" ${t.private ? "" : `data-tx="${esc(t.id)}" role="button" tabindex="0"`}><div class="row-main"><div>${esc(t.description)}${t.pending ? '<span class="tag">pending</span>' : ""}${hid}</div><div class="muted small">${esc(t.category)} \xB7 ${esc(acctName(data, t.account))}${t.note ? ` \xB7 ${esc(t.note)}` : ""}</div></div>
            <div class="row-num ${t.amount < 0 ? "" : "pos"}">${t.amount < 0 ? "" : "+"}${money(t.amount)}</div></div>`;
    }).join("")}</div></div>`;
  },
  paydays() {
    const pd = planData();
    const efs = pd.profile.emergencyFund;
    const { before, paydays } = paydayPlan(pd, today, 8);
    const several = incomesOf(pd.profile).length > 1;
    const row = (label, amount, total, sub = "", cls = "") => `<div class="alloc ${cls}">
      <div class="alloc-top"><span>${label}</span><strong>${money(amount)}</strong></div>
      <div class="bar"><span style="width:${Math.max(0, Math.min(100, amount / total * 100))}%"></span></div>
      ${sub ? `<div class="muted small">${sub}</div>` : ""}</div>`;
    const billList = (items) => `<div class="list">${items.map((e) => `<div class="row"><div class="row-main"><div>${esc(e.name)}${e.paid ? '<span class="tag ok">paid</span>' : ""}${e.autopay ? '<span class="tag">autopay</span>' : ""}${e.fromSetAside ? '<span class="tag ok">from set-aside</span>' : ""}${e.estimated ? '<span class="tag est">estimate</span>' : ""}</div>
      <div class="muted small">${e.late ? lateText(e) : `${e.paid ? "Paid " : ""}${dayLabel(e.date)}`} \xB7 ${esc(acctName(data, e.account))}</div></div><div class="row-num">${money(-e.amount)}${e.share != null && e.share < 0.999 ? `<div class="muted small">${shareTag(e).replace(/<[^>]+>/g, "")}</div>` : ""}</div></div>`).join("") || '<p class="muted">Nothing due.</p>'}</div>`;
    const card = (p, i) => {
      const extraTotal = p.extras.reduce((s, x) => s + x.amount, 0);
      const setTotal = p.setAsides.reduce((s, x) => s + x.amount, 0);
      const headline = p.short ? `<span class="${p.belowFloor && !p.wasBelow ? "neg" : ""}">Emergency fund dips to ${money(p.efHave)}</span>` : `${p.transfers.map((t) => `${money(t.total)} to ${esc(acctName(data, t.id))}`).join("<br>") || "No transfers"}<br>${p.skippedToFund ? `Extra skipped: ${money(p.skippedToFund)} to the emergency fund${p.extras.length ? "<br>" : ""}` : ""}${p.extras.length ? `${money(extraTotal)} extra to ${esc(p.extras[0].name)}${p.extras.length > 1 ? ` +${p.extras.length - 1}` : ""}` : p.skippedToFund ? "" : "No extra this week"}`;
      const skipRow = p.skipped ? `<div class="skip-row muted small">${p.skippedToFund ? `Extra payment skipped: ${money(p.skippedToFund)} goes to the emergency fund instead${p.extras.length ? ` (that fills it), and ${money(extraTotal)} still goes to ${esc(p.extras[0].name)}` : ""}.` : "The emergency fund is full, so the extra payment still goes to debt."}
          <button class="ghost small" data-do="skip-extra" data-date="${p.date}" data-skip="0">Undo</button></div>` : p.extras.some((x) => !x.done) && p.efHave < efs.target - 5e-3 ? `<div class="skip-row"><button class="ghost small" data-do="skip-extra" data-date="${p.date}" data-skip="1">Skip the extra payment: fill the emergency fund instead</button></div>` : "";
      const parts = (xs) => xs.filter(([, v]) => Math.abs(v) > 5e-3).map(([k, v]) => `${esc(k)} ${v < 0 ? `\u2212${money(-v)}` : money(v)}`).join(" \xB7 ");
      const transfers = [
        p.keep.total >= 0 ? { to: esc(acctName(data, p.keep.id)), verb: "Keep", note: "Paycheck lands here", amount: p.keep.total, detail: parts(p.keep.parts) } : {
          to: esc(acctName(data, p.keep.id)),
          verb: "Keep",
          note: "Paycheck lands here",
          amount: 0,
          detail: `All of it goes in the transfer${p.transfers.length > 1 ? "s" : ""} below, with ${money(-p.keep.total)} more of what\u2019s already here: ${parts(p.keep.parts)}`
        },
        // A paycheck that landed in another account and isn't needed there.
        ...p.moves.map((m) => ({ key: `move-${m.id}`, from: m.id, toId: p.keep.id, to: esc(acctName(data, p.keep.id)), verb: `Move from ${esc(acctName(data, m.id))}`, amount: m.total, detail: `More than it needs this week: ${parts(m.parts)}` })),
        ...p.transfers.map((t) => ({ key: `xfer-${t.id}`, from: p.keep.id, toId: t.id, to: esc(acctName(data, t.id)), verb: "Transfer", amount: t.total, detail: parts(t.parts) })),
        ...p.extras.map((x) => ({ key: `extra-${x.id}`, from: x.account || p.keep.id, toId: x.id, to: esc(x.name), verb: `Pay extra from ${esc(acctName(data, x.account || p.keep.id))}`, amount: x.amount, detail: x.paysOff ? '<span class="tag ok">pays it off</span>' : `${pct(x.apr)} APR, highest first` }))
      ];
      const cameOn = p.checks.find((c) => c.cameOn)?.cameOn;
      const since = addDays(cameOn || (today < p.date ? today : p.date), -1);
      return `<details class="card payday" ${i === 0 ? "open" : ""}>
        <summary><div class="pd-head"><div><div class="label">${dayLabel(p.date)}${p.wentBy ? ` \xB7 this week\u2019s, ${p.paidEarly ? "came early" : "came in"} ${dayShort(cameOn)}${allChecked(p) ? "" : " \xB7 not done yet"}` : p.paidEarly ? ` \xB7 came early, ${dayShort(p.checks.find((c) => c.cameOn).cameOn)}` : p.late ? " \xB7 paycheck not in yet" : p.cameIn ? " \xB7 paycheck is in" : p.expectedOn ? ` \xB7 usually in ${dayLabel(p.expectedOn)}` : ""}</div><div class="big-ish">${money(p.pay)}</div>${several ? `<div class="muted small">${p.checks.map((c) => esc(c.name)).join(" + ")}</div>` : ""}${p.paidEarly && Math.abs(p.pay - p.checks.reduce((x, c) => x + (c.expected || c.amount), 0)) > 5e-3 ? `<div class="muted small">expected ${money(p.checks.reduce((x, c) => x + (c.expected || c.amount), 0))}</div>` : ""}</div>
          <div class="right small">${headline}<div class="pd-progress" data-date="${p.date}"></div></div></div></summary>
        <h2 style="margin-top:12px">Payday transfers</h2>
        ${p.wentBy && !allChecked(p) ? `<p class="muted small">This week\u2019s payday went by without these checked off, so it stays up until they are. They\u2019re worked out from today\u2019s balances: check each one off once it\u2019s done. Whatever isn\u2019t done by ${dayLabel(p.next)} goes in with that paycheck.</p>` : ""}
        <div class="xfers">${transfers.map((t) => `<div class="xfer ${t.key ? "todo" : ""}" ${t.key ? `data-date="${p.date}" data-key="${t.key}" data-amt="${t.amount}" data-from="${esc(t.from || "")}" data-to="${esc(t.toId || "")}" data-since="${since}"` : ""}>${t.key ? '<button class="check" aria-label="Mark done"></button>' : ""}<div class="row-main"><div class="muted small">${t.verb}${t.note ? ` \xB7 ${t.note}` : ""}</div><div><strong>${t.to}</strong></div>${t.detail ? `<div class="muted small">${t.detail}</div>` : ""}</div><div class="row-num big-ish">${money(t.amount)}</div></div>`).join("")}</div>
        ${skipRow}
        <h2 style="margin-top:14px">Where the ${money(p.pay)} ${p.rolled ? `and last week\u2019s ${money(p.rolled)} go` : "goes"}</h2>
        ${p.rolled ? `<p class="muted small">${money(p.rolled)} of last week\u2019s spending money wasn\u2019t spent, so it goes with this paycheck${p.extras.length ? ": after the bills, to debt" : p.wasBelow ? `: this week to the emergency fund, which is under its ${money(efs.floor)} floor (once it\u2019s back up, leftovers go to debt)` : ": after the bills, to the emergency fund"}.</p>` : ""}
        <div class="allocs">
          ${row(`Bills ${dayShort(addDays(p.date, 1))} \u2013 ${dayShort(p.next)}`, p.billsTotal, p.pay, `${p.items.filter((e) => !e.fromSetAside).length} payments, listed below`)}
          ${row("Spending money", p.spending, p.pay, p.days === 7 ? "Groceries, gas, food: the week\u2019s slush fund" : `Groceries, gas, food: ${p.days} days of the ${money(pd.profile.weeklyEveryday || 0)} a week, until the next payday`)}
          ${p.envelopes.map((v) => row(esc(v.name), v.amount, p.pay, `For ${dayLabel(v.date)} \xB7 kept in ${esc(acctName(data, v.account))}`)).join("")}
          ${setTotal ? row("Set aside", setTotal, p.pay, p.setAsides.filter((x) => x.amount > 0).map((x) => `${esc(x.name.replace(/\s*\(.*\)/, ""))} ${money(x.amount)}${x.dueNow ? " (due this week, tops it up)" : ` \xB7 ${money(x.saved)} of ${money(x.total)} by ${dayShort(x.due)}`}`).join("<br>")) : ""}
          ${p.ef ? row("Emergency fund", p.ef, p.pay, `${p.skippedToFund ? `With the ${money(p.skippedToFund)} extra payment you skipped; ` : ""}${i > 0 && paydays[i - 1].short ? "Refills last week\u2019s dip; " : ""}${p.efHave >= efs.target - 5e-3 ? `brings it up to ${money(efs.target)}` : p.wasBelow ? `back up to the ${money(efs.floor)} floor before any extra on debt: ${money(p.efHave)} of ${money(efs.target)} after this` : `${money(p.efHave)} of ${money(efs.target)} after this${p.skippedToFund ? "" : ` (max ${money(efs.maxPerPayday)} a payday)`}`}`) : ""}
          ${extraTotal ? row("Extra on debt", extraTotal, p.pay, p.extras.map((x) => `${esc(x.name)} ${money(x.amount)}${x.paysOff ? " \xB7 paid off!" : ""}`).join("<br>"), "extra") : ""}
          ${p.short ? `<div class="alert ${p.belowFloor && !p.wasBelow ? "bad" : "warn"}">This week\u2019s bills and spending money are ${money(p.short)} more than the paycheck, so that comes out of the emergency fund: <strong>${money(p.efHave)}</strong> after it${!p.belowFloor ? ` (floor ${money(efs.floor)}). Next payday refills it.` : p.wasBelow ? `, still under the ${money(efs.floor)} floor. ${paydays[i + 1]?.efHave >= efs.floor - 5e-3 ? `${dayShort(paydays[i + 1].date)}\u2019s paycheck fills` : "The next paychecks fill"} it back to the floor before any extra on debt.${p.short <= p.spending ? ` Spending ${money(p.short)} less this week keeps it from dipping.` : ""}` : `, below the ${money(efs.floor)} floor. Cut spending or move a bill.`}</div>` : ""}
        </div>
        <h2 style="margin-top:14px">Bills ${dayShort(addDays(p.date, 1))} \u2013 ${dayShort(p.next)}</h2>
        ${billList(p.items)}
      </details>`;
    };
    return `
      ${plans().followFull ? `<p class="muted small">Full pay: every paycheck from today on at its full take-home, with the vacation fund paid back with the first paycheck of each month${incomesOf(data.profile).some((i) => i.vacationKeep > 0) ? ", less what it keeps for the bills paid from it" : ""}. A paycheck that\u2019s already in counts as what came in. What you check off counts on both plans.</p>` : ""}
      ${separateMoney() ? `${whoseBar()}<p class="muted small">Money is separate: these are ${planPerson() === household().me.id ? "your" : `${esc(memberName(planPerson()))}\u2019s`} paydays, covering ${planPerson() === household().me.id ? "your" : "their"} own bills and debts and ${planPerson() === household().me.id ? "your" : "their"} share of the joint ones.${whoseNow() === "all" ? " Pick a name to see someone else\u2019s." : ""}</p>` : ""}
      ${!paydays.length ? `<div class="card"><h2>No paydays yet</h2><p class="muted">Add ${separateMoney() && planPerson() !== household().me.id ? "their" : "your"} pay (More \u2192 Income &amp; budget) to see where each paycheck goes.</p>
        <div class="controls"><a class="button ghost" href="#budget">Income &amp; budget</a></div></div>` : ""}
      ${!paydays[0]?.wentBy && (before.items.length || before.spendLeft || before.setAside?.length || before.unspent) ? `<div class="card">
        <h2>Until ${dayShort(before.to)}\u2019s payday</h2>
        <p class="muted small">Due through ${dayLabel(before.to)}, paid from the ${money(before.cash)} already in the bank${paydays[0]?.paidEarly ? " (not counting the paycheck that came in early: it\u2019s on that payday\u2019s card below)" : ""}.</p>
        ${billList(before.items)}
        <p class="small" style="margin-top:8px">${afterThese([
      ...before.spendLeft ? [`the ${money(before.spendLeft)} spending money left this week`] : [],
      // (What earlier paydays already put aside for a bill that's due later stays put.)
      ...(before.setAside || []).map((x) => `the ${money(x.amount)} set aside for ${esc(x.name)} (due ${dayShort(x.due)})`),
      ...before.unspent ? [`the ${money(before.unspent)} last week didn\u2019t spend (it goes with ${paydays[0] ? `${dayShort(paydays[0].date)}\u2019s` : "the next"} paycheck)`] : []
    ])}, ${before.cashAfter >= 0 ? `about <strong>${money(before.cashAfter)}</strong> is left` : -before.cashAfter <= (before.setAside || []).reduce((t, x) => t + x.amount, 0) + 5e-3 ? `<strong>${money(-before.cashAfter)}</strong> of the set-aside gets used until ${dayShort(before.to)}\u2019s paycheck puts it back` : `that\u2019s <strong>${money(-before.cashAfter)}</strong> more than is in the bank`}. Paydays then build the ${money(efs.target)} emergency fund${efs.buffer?.amount ? ` (plus a ${money(efs.buffer.amount)} buffer in ${esc(acctName(data, efs.buffer.account || incomesOf(pd.profile)[0]?.account || "main"))})` : ""}.</p>
      </div>` : ""}
      ${paydays.map(card).join("")}
      <p class="muted small">Interest is added once a month (estimated), so a payoff amount can be a few dollars off: pay what the card says is owed. Amounts update with each daily update.</p>`;
  },
  links() {
    const live = data.links || { items: [], accounts: [] };
    const targets = [
      ...data.debts.filter((d) => !d._limited).map((d) => ({ id: d.id, label: d.name })),
      ...data.profile.accounts.filter((a) => !a._limited).map((a) => ({ id: a.id, label: a.name }))
    ];
    const ago = (iso) => {
      if (!iso) return "never";
      const m = Math.round((Date.now() - Date.parse(iso)) / 6e4);
      return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
    };
    return `
      <div class="card">
        <h2>Link a card or bank</h2>
        <p class="muted small">Read-only through Plaid: balances, card APRs, minimums and due dates, and transactions. The app checks every 15 minutes and whenever you open it; each bank sends Plaid what\u2019s new a few times a day. Nothing can move money.</p>
        <p class="muted small">Tip: link from Safari, not the Home Screen app. Some banks send you to their own site to sign in and come back to Safari.</p>
        <div class="controls"><button id="plaid-link">+ Link an account</button>${live.items.length ? '<button class="ghost" id="plaid-sync">Refresh now</button>' : ""}</div>
        <p class="muted small" id="plaid-msg"></p>
      </div>
      ${live.items.filter((it) => !it.others).map((it) => `<div class="card">
        <div class="debt-head"><div><strong>${esc(it.institution)}</strong><div class="muted small">${it.bankAt ? `Bank last sent data ${esc(clock(it.bankAt))} \xB7 checked ${ago(it.syncedAt)}` : `Updated ${ago(it.syncedAt)}`}</div></div>
          <div class="right">${it.error ? `<button data-fix="${esc(it.item_id)}">Fix login</button>` : '<span class="tag ok">connected</span>'}</div></div>
        ${it.error ? `<div class="alert warn small">${esc(it.error.message)}</div>` : ""}
        <div class="list">${live.accounts.filter((a) => a.item_id === it.item_id).map((a) => `<div class="row"><div class="row-main">
            <div>${esc(a.name)} <span class="muted small">\xB7\xB7${esc(a.mask || "")}</span></div>
            <label class="muted small">This is <select data-map="${esc(a.account_id)}"><option value="">(not used)</option>${a.linkedTo === "_hidden" ? '<option value="_hidden" selected>Something you can\u2019t see</option>' : ""}${targets.map((t) => `<option value="${esc(t.id)}" ${a.linkedTo === t.id ? "selected" : ""}>${esc(t.label)}</option>`).join("")}</select></label>
          </div><div class="row-num">${money(a.type === "credit" || a.type === "loan" ? a.current : a.available ?? a.current)}</div></div>`).join("") || '<p class="muted small">No accounts yet; the first pull can take a minute.</p>'}</div>
        <details class="notes"><summary>Remove this link</summary><p class="muted small">Stops pulling data from ${esc(it.institution)}. On Plaid's free plan this doesn't give back a link slot.</p><button class="ghost" data-remove="${esc(it.item_id)}">Remove</button></details>
      </div>`).join("")}
      ${live.items.filter((it) => it.others).map((it) => `<div class="card"><div class="debt-head"><div><strong>${esc(it.institution)}</strong><div class="muted small">Linked by ${esc(it.owner || "someone else")}; only they see its accounts</div></div><span class="tag ok">connected</span></div></div>`).join("")}`;
  },
  accounts() {
    const ago = (d) => {
      const n = daysBetween(d, today);
      return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
    };
    return `
      ${whoseBar()}
      <div class="card"><div class="list">${viewData().profile.accounts.map((a) => `<div class="row">
        <div class="row-main"><div><strong>${esc(a.name)}</strong>${a.live ? '<span class="tag ok">linked</span>' : ""}${ownerTag(a)}</div>
          <div class="muted small">${a.asOf ? `As of ${ago(a.asOf)}` : "No balance yet"}${a.role ? ` \xB7 ${esc(a.role)}` : ""}</div>
          ${a.notYet ? `<div class="muted small">${notYetText(a)}</div>` : ""}
          ${a._limited ? onlyTheirs(a) : `<div class="card-actions left">${a.live ? "" : `<button class="ghost small" data-balance="account:${esc(a.id)}">Update balance</button>`}${editBtn("account", a.id)}</div>`}</div>
        <div class="row-num big-ish ${a.balance < 0 ? "neg" : ""}">${money(a.balance)}</div></div>`).join("") || '<p class="muted">No accounts yet.</p>'}</div>
        <div class="controls">${addBtn("account", "+ Add an account")}</div></div>
      <p class="muted small">Checking, savings and cash. Cards and loans go under Debts. Link an account (More \u2192 Linked cards &amp; banks) and its balance and transactions update by themselves.</p>`;
  },
  budget() {
    const st = data.profile;
    const ef = st.emergencyFund || {};
    const pd = planData();
    const b = budget(pd);
    const line = (label, value) => `<div class="row"><div class="row-main muted">${label}</div><div class="row-num">${value}</div></div>`;
    const wide = (label, value) => `<div class="row stack"><div class="muted">${label}</div><div>${value}</div></div>`;
    const pay = payload.incomes || [];
    const me = household().me;
    const sep = separateMoney();
    const cmp = together() ? compareMoney(data, today, payload.follow === "full" ? (d) => fullPayData(d, today) || d : void 0) : null;
    const freeLabel = (m) => m ? monthLabel(m) : "over 10 yrs";
    return `
      <div class="card"><div class="debt-head"><h2>Pay</h2>${addBtn("income", "+ Add pay")}</div>
        <div class="list">${pay.map((rec) => {
      const i = (st.incomes || []).find((x) => x.id === rec.id) || rec;
      const based = i.actual ? `${i.actual.count === 1 ? "your last paycheck" : i.actual.count === 2 ? "your last 2 paychecks, averaged" : `the middle of your last ${i.actual.count} paychecks`} (latest ${money(i.actual.lastAmount)} on ${dayShort(i.actual.lastOn)})` : "";
      return `<div class="row tap" data-edit="income:${esc(i.id)}"><div class="row-main">
          <div><strong>${esc(i.name)}</strong>${ownerTag(i)}</div>
          <div class="muted small">${money(i.amount)} ${payWhen(i)}${i.account ? ` \xB7 lands in ${esc(acctName(data, i.account))}` : ""}</div>
          ${based ? `<div class="muted small">From ${based}. You entered ${money(i.entered)}.${i.leadDays ? ` It\u2019s been coming in ${i.leadDays} day${i.leadDays === 1 ? "" : "s"} before payday, so the plans expect it then.` : ""}</div>` : ""}
          ${i.fullAmount > 0 || i.vacation > 0 ? `<div class="muted small">Full paycheck: ${[i.fullAmount > 0 ? `${money(i.fullAmount)} take-home` : "", i.vacation > 0 ? `${money(i.vacation)} to the vacation fund, back at the start of each month${i.vacationKeep > 0 ? ` (it keeps ${money(i.vacationKeep)} for the bills paid from it)` : ""}` : ""].filter(Boolean).join(" and ")}. The Full pay plan (switch at the top of Home, Paydays, Debts and Cash flow) plans with it.</div>` : ""}</div>
          <div class="row-num">${money(i.amount * ({ weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 }[i.frequency] || 52) / 12)}<div class="muted small">a month</div>${rec._limited ? "" : editBtn("income", i.id)}</div></div>`;
    }).join("") || '<p class="muted">No pay yet. Add each paycheck (yours and, if you share the budget, your partner\u2019s): how much, how often and where it lands.</p>'}</div>
        ${pay.length ? '<p class="muted small">Once paychecks come into a linked account, the plans use what you\u2019re really paid: the middle of your last 4, so one odd check (short or with a bonus) barely moves them.</p>' : ""}
        ${pay.length ? `<div class="list">${line("Take-home, about a month", `<strong>${money(monthlyIncome(st))}</strong>`)}</div>` : ""}</div>
      ${together() ? `<div class="card"><div class="debt-head"><h2>Money</h2><button class="ghost small" data-do="settings" data-only="money,split" data-title="Money">Change</button></div>
        <p>${sep ? "<strong>Separate.</strong> Each of you covers your own bills, debts and spending money, plus your share of what\u2019s joint (" + (st.split === "income" ? "split by how much each of you makes" : "split evenly") + "). Each of you has your own paydays and plan." : "<strong>Pooled.</strong> All the pay goes toward everything: one plan, and extra goes to whichever debt has the highest interest, whoever\u2019s it is."}</p>
        <h2 style="margin-top:12px">Pooled or separate: when you\u2019d be debt-free</h2>
        <div class="list">
          ${[["Pooled", cmp.pooled, sep ? "" : "what you\u2019re doing now"], ["Separate", cmp.separate, sep ? "what you\u2019re doing now" : "when the last of you is done"]].map(([label, x, sub]) => `<div class="row">
            <div class="row-main"><div><strong>${label}</strong></div>${sub ? `<div class="muted small">${sub}</div>` : ""}</div>
            <div class="row-num">${freeLabel(x.debtFree)}<div class="muted small">${money(x.interest)} interest</div></div></div>`).join("")}
          ${cmp.separate.people.map((x) => `<div class="row"><div class="row-main muted">Separate: ${x.id === me.id ? "you" : esc(x.name)}</div>
            <div class="row-num">${x.noDebt ? '<span class="muted">no debts</span>' : `${freeLabel(x.debtFree)}<div class="muted small">${money(x.interest)} interest</div>`}</div></div>`).join("")}
        </div>
        <p class="muted small">Switch any time; nothing is lost, the plans just follow. With separate money, private things only count in their owner\u2019s plan.</p></div>` : ""}
      <div class="card"><div class="debt-head"><h2>Spending money</h2>${sep ? '<button class="ghost small" data-do="my-spending">Edit mine</button>' : '<button class="ghost small" data-do="settings">Edit</button>'}</div><div class="list">
        ${sep ? household().members.map((m) => {
      const x = personData(data, m.id).profile;
      return line(m.id === me.id ? "You" : esc(m.name), `${money(x.weeklyEveryday || 0)} a week${x.everydayAccount ? ` \xB7 ${esc(acctName(data, x.everydayAccount))}` : ""}`);
    }).join("") : `${line("Per week", money(st.weeklyEveryday || 0))}
        ${line("Kept in", esc(acctName(data, st.everydayAccount) || "\u2014"))}`}
        ${line("Starts over on", esc(st.weekStart || weekStartOf(st)))}
        ${wide("Counts as spending money", esc((st.everydayCategories || []).join(", ") || "\u2014"))}</div></div>
      <div class="card"><div class="debt-head"><h2>Emergency fund</h2><button class="ghost small" data-do="settings">Edit</button></div><div class="list">
        ${line("Goal", money(ef.target || 0))}
        ${line("Never below", money(ef.floor || 0))}
        ${line("Fill at most", ef.maxPerPayday ? `${money(ef.maxPerPayday)} a payday` : "no limit")}
        ${line("Kept in", esc(acctName(data, ef.account) || "\u2014"))}
        ${line("Extra buffer", ef.buffer?.amount ? `${money(ef.buffer.amount)} in ${esc(acctName(data, ef.buffer.account || pay[0]?.account))}` : "none")}</div>
        ${sep ? '<p class="muted small">With separate money, each of you builds your share of it.</p>' : ""}</div>
      <div class="card"><div class="debt-head"><h2>${sep ? `${planLabel()} month` : "Payday transfers"}</h2><button class="ghost small" data-do="settings">Edit</button></div><div class="list">
        ${line("Round to", st.roundTo >= 1 ? money(st.roundTo) : "the cent")}
        ${wide("Each month", `${money(b.income)} pay \xB7 ${money(b.bills)} bills \xB7 ${money(b.debtPayments)} debt payments \xB7 ${money(b.everyday)} spending money`)}
        ${line("Left over each month", `<strong>${money(b.leftover)}</strong>`)}</div></div>`;
  },
  categories() {
    const st = data.profile;
    const count = {};
    for (const t of data.transactions) count[t.category] = (count[t.category] || 0) + 1;
    const used = new Set([...Object.keys(count), ...data.bills.map((x) => x.category), ...Object.values(st.categoryRules || {})]);
    const everyday = new Set(st.everydayCategories || []);
    const rules = Object.entries(st.categoryRules || {}).sort((x, y) => x[0].localeCompare(y[0]));
    return `
      <div class="card"><h2>Categories</h2>
        <p class="muted small">Ticked categories count against your weekly spending money. The rest are bills, payments and income.</p>
        <div class="list">${categories().map((c) => `<div class="row">
          <label class="check-row"><input type="checkbox" data-do="toggle-everyday" data-cat="${esc(c)}" ${everyday.has(c) ? "checked" : ""}><span>${esc(c)}</span></label>
          <div class="row-num muted small">${count[c] ? `${count[c]}` : ""}${!used.has(c) ? ` <button class="ghost small" data-do="del-category" data-cat="${esc(c)}" aria-label="Remove ${esc(c)}">\u2715</button>` : ""}</div></div>`).join("")}</div>
        <form class="controls"><input name="newcat" placeholder="New category" maxlength="40"><button class="ghost" data-do="add-category">Add</button></form></div>
      <div class="card"><h2>Automatic rules</h2>
        <p class="muted small">When a bank transaction\u2019s name contains the text, it goes in that category. Changing a transaction\u2019s category by hand always wins.</p>
        <div class="list">${rules.map(([pat, cat]) => `<div class="row"><div class="row-main">\u201C${esc(pat)}\u201D \u2192 <strong>${esc(cat)}</strong></div>
          <div class="row-num"><button class="ghost small" data-do="del-rule" data-pattern="${esc(pat)}" aria-label="Remove rule">\u2715</button></div></div>`).join("") || '<p class="muted">No rules yet. Tap a transaction on the Spending page to make one.</p>'}</div>
        <form class="rule-form"><input name="pattern" placeholder="Text in the name, like coffee" maxlength="60">
          <select name="category">${categories().map((c) => `<option>${esc(c)}</option>`).join("")}</select>
          <label class="check-row"><input type="checkbox" name="apply" checked><span>Also re-file past transactions</span></label>
          <button data-do="add-rule">Add rule</button></form></div>`;
  },
  more() {
    const link = (href, title, sub) => `<a class="row link" href="${href}"><div class="row-main"><div><strong>${title}</strong></div><div class="muted small">${sub}</div></div><div class="row-num muted">\u203A</div></a>`;
    const b = budget(data);
    const open = data.profile.openItems.filter((i) => !i.done).length;
    const items = data.links?.items || [];
    const s = data.profile;
    return `<div class="card"><div class="list">
      ${link("#budget", "Income & budget", incomesOf(s).length ? `${money(monthlyIncome(s))} a month take-home \xB7 ${separateMoney() ? "separate money" : `${money(s.weeklyEveryday || 0)} a week spending money`}` : "Set up your pay and spending money")}
      ${link("#accounts", "Accounts", `${s.accounts.length} account${s.accounts.length === 1 ? "" : "s"} \xB7 ${money(cashInBank(s))}`)}
      ${link("#bills", "Bills & subscriptions", `${money(b.bills)} a month`)}
      ${link("#categories", "Categories & rules", `${Object.keys(s.categoryRules || {}).length} automatic rules`)}
      ${link("#links", "Linked cards & banks", items.length ? `${items.length} linked${items.some((i) => i.error) ? " \xB7 needs attention" : ""}` : "Pull balances and card details automatically")}
      ${link("#household", "Household", together() ? `${household().members.map((m) => esc(m.name)).join(", ")} \xB7 invites, devices, sign out` : "Invite your partner \xB7 your devices \xB7 sign out")}
      ${link("#settings", "Notifications", "Turn on, send a test, choose times")}
      ${link("#cashflow", "Cash flow", "Money in the bank, next 90 days")}
      ${Object.keys(data.utilities || {}).length ? link("#utilities", "Electric & gas", "Monthly estimates and rates") : ""}
      ${link("#todo", "To-do", `${open} open item${open === 1 ? "" : "s"}`)}
    </div></div>
    <div class="card"><h2>Backup</h2><p class="muted small">Download everything (accounts, debts, bills, transactions and history) as one file. Bank logins aren\u2019t included.</p>
      <div class="controls"><a class="button ghost" href="/api/export" download>Download a backup</a></div></div>`;
  },
  household() {
    return '<div id="household"><p class="muted">Loading\u2026</p></div>';
  },
  settings() {
    return `
      <div class="card" data-push="full"></div>
      <div class="card" id="schedule"><p class="muted">Loading\u2026</p></div>
      <div class="card"><h2>What each one means</h2><ul class="plain">
        <li><strong>Daily summary:</strong> payments due soon, days cash runs short, and anything that needs updating.</li>
        <li><strong>Bills due soon only:</strong> just the payments coming up.</li>
        <li><strong>Reminder to send today's transactions:</strong> only if today's update hasn't come in yet.</li>
      </ul><p class="muted small">Tip: to hide amounts on the lock screen, go to iPhone Settings \u2192 Notifications \u2192 Budget \u2192 Show Previews \u2192 When Unlocked.</p></div>`;
  },
  bills() {
    const vd = viewData();
    const b = budget(vd);
    const debtIds = new Set(data.debts.map((d) => d.id));
    const onCards = vd.subscriptions.filter((s) => debtIds.has(s.chargedTo) && s.amount && /monthly/i.test(s.often) && !/cancel|gone/i.test(s.decision || "")).reduce((s, x) => s + x.amount, 0);
    const refName = (id) => id ? acctName(data, id) !== id ? acctName(data, id) : data.debts.find((d) => d.id === id)?.name || id : "";
    const bars = vd.bills.filter((x) => !x.fromVacation).sort((x, y) => billMonthly(y) - billMonthly(x)).map((x) => ({
      label: x.name.replace(/\s*\(.*\)/, ""),
      value: billMonthly(x),
      valueLabel: money(billMonthly(x)),
      rows: [{ value: money(billMonthly(x)), label: "a month" }, ...x.everyMonths > 1 ? [{ value: money(x.amount), label: `every ${x.everyMonths} months` }] : [], { value: x.dueDays.join(" & "), label: "due day" }]
    }));
    return `
      ${whoseBar()}
      <div class="card">
        <h2>Recurring bills \xB7 ${money(b.bills)} a month</h2>
        ${chart("c-bills", (el) => barChart(el, bars, { label: "Bills per month" }))}
      </div>
      ${vd.bills.some((x) => x.found) ? `<div class="card"><h2>Found from your bank</h2>
        <p class="muted small">These come out every month but aren\u2019t on your bill list, so the plans count them as bills already. Add one to change it, or say it isn\u2019t a bill.</p>
        <div class="list">${vd.bills.filter((x) => x.found).map((x) => `<div class="row"><div class="row-main"><div><strong>${esc(x.name)}</strong><span class="tag">found</span></div>
          <div class="muted small">Monthly around the ${ordinal(x.dueDays[0])} \xB7 ${esc(acctName(data, x.paidFrom))}${x.lastPaid ? ` \xB7 last ${money(x.lastPaid.amount)} on ${dayShort(x.lastPaid.date)}` : ""}</div>
          <div class="card-actions left"><button class="ghost small" data-do="keep-found" data-id="${esc(x.id)}">Add as a bill</button><button class="ghost small" data-do="not-a-bill" data-key="${esc(x.foundKey)}">Not a bill</button></div></div>
          <div class="row-num">${money(x.amount)}</div></div>`).join("")}</div></div>` : ""}
      <div class="card"><div class="list">
        ${vd.bills.filter((x) => !x.found).map((x) => `<div class="row tap" data-edit="bill:${esc(x.id)}"><div class="row-main"><div><strong>${esc(x.name)}</strong>${ownerTag(x)}${x.occasion ? '<span class="tag ok">occasion</span>' : ""}${x.needsInfo ? '<span class="tag est">identify</span>' : ""}${x.autopay ? '<span class="tag">autopay</span>' : ""}${x.fromVacation ? '<span class="tag">vacation fund</span>' : ""}</div>
          <div class="muted small">Due ${x.dueDays.join(" & ")}${x.movedFrom ? ` (it moved from the ${x.movedFrom.map(ordinal).join(" & ")})` : ""}${x.everyMonths > 1 ? ` \xB7 every ${x.everyMonths} months${x.nextDue ? `, next ${dayShort(nextOccurrence(x, today))}` : ""}` : ""}${x.fromVacation ? " \xB7 paid from the vacation fund, not a paycheck: nothing is set aside for it" : x.paidFrom ? ` \xB7 ${esc(acctName(data, x.paidFrom))}` : ""}</div>
          ${x.lastPaid ? `<div class="muted small">${Object.keys(x.paidOn || {}).length ? '<span class="tag ok">paid</span> ' : ""}${x.late ? `<span class="tag est">${dayShort(x.late[0].date)} ${x.autopay ? "not out yet" : "not paid yet"}</span> ` : ""}Last paid ${money(x.lastPaid.amount)} on ${dayShort(x.lastPaid.date)}${x.averaged ? ` \xB7 it changes every time, so the plans use the average of the last ${x.averaged}` : x.entered != null && Math.abs(x.entered - x.amount) > 5e-3 ? ` (you entered ${money(x.entered)})` : ""}</div>` : ""}
          ${x.utility && data.utilities[x.utility]?.levelFrom ? `<div class="muted small">${levelNote(data.utilities[x.utility])}</div>` : ""}
          ${x.notes ? x.notes.length > 60 ? `<details class="notes"><summary>Details</summary><div class="muted small">${esc(x.notes)}</div></details>` : `<div class="muted small">${esc(x.notes)}</div>` : ""}</div>
          <div class="row-num">${money(x.amount)}${x.everyMonths > 1 ? `<div class="muted small">${money(billMonthly(x))}/mo</div>` : ""}${x._limited ? "" : editBtn("bill", x.id)}</div></div>`).join("") || '<p class="muted">No bills yet.</p>'}
      </div>
      <div class="controls">${addBtn("bill", "+ Add a bill")}${addBtn("bill", "+ Add an occasion", { occasion: true, everyMonths: 12, category: "Occasions", autopay: false }, "Add an occasion")}</div></div>
      <div class="card">
        <h2>Subscriptions and automatic charges</h2>
        <p class="muted small">${money(onCards)} a month is still charged to credit cards.</p>
        <div class="list">${vd.subscriptions.map((x) => `<div class="row tap" data-edit="sub:${esc(x.id)}"><div class="row-main">
          <div><strong>${esc(x.name)}</strong>${ownerTag(x)}${x.decision ? `<span class="tag ${/cancel|gone/i.test(x.decision) ? "" : "ok"}">${esc(x.decision)}</span>` : ""}</div>
          <div class="muted small">${esc(x.often)}${x.day ? ` \xB7 day ${esc(x.day)}` : ""}${x.chargedTo ? ` \xB7 ${esc(refName(x.chargedTo))}` : ""}${x.moveTo ? ` \u2192 move to ${esc(refName(x.moveTo))}` : ""}</div>
          ${x.notes ? `<details class="notes"><summary>Details</summary><div class="muted small">${esc(x.notes)}</div></details>` : ""}</div>
          <div class="row-num">${x.amount != null ? money(x.amount) : "?"}${x._limited ? "" : editBtn("sub", x.id)}</div></div>`).join("") || '<p class="muted">None yet.</p>'}</div>
        <div class="controls">${addBtn("sub", "+ Add a subscription")}</div>
      </div>`;
  },
  utilities() {
    return Object.entries(data.utilities).map(([key, u]) => {
      const cols = Object.entries(u.months).map(([m, v]) => ({
        axis: monthShort(m),
        value: v.amount,
        estimate: !v.actual,
        title: `${monthLabel(m)} usage`,
        rows: [{ value: money(v.amount), label: v.actual ? "actual bill" : "estimated bill" }, ...v.usage == null ? [] : [{ value: v.usage.toLocaleString(), label: u.unit }]]
      }));
      return `
      <div class="card">
        <div class="debt-head"><h2>${esc(u.name)}</h2>${editBtn("utility", key, "Edit months")}</div>
        <div class="legend"><span><i class="key"></i>Actual</span><span><i class="key est"></i>Estimate</span></div>
        ${chart("c-u-" + key, (el) => columnChart(el, cols, { label: `${u.name} bill by month` }))}
        ${u.levelFrom ? `<p class="small">${levelNote(u)}</p>` : ""}
        ${u.payNote ? `<p class="muted small">${esc(u.payNote)}</p>` : ""}
        <ul class="plain muted small">${(u.notes || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
        <details><summary>Numbers and rates</summary>
          <table><thead><tr><th>Usage month</th><th class="num">${esc(u.unit)}</th><th class="num">Bill</th></tr></thead><tbody>
          ${Object.entries(u.months).map(([m, v]) => `<tr><td>${monthLabel(m)}</td><td class="num">${v.usage == null ? "" : v.usage.toLocaleString()}</td><td class="num">${money(v.amount)}${v.actual ? '<span class="tag ok">actual</span>' : '<span class="tag est">estimate</span>'}</td></tr>`).join("")}
          </tbody></table>
          <table style="margin-top:10px"><tbody>${Object.entries(u.rates || {}).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${k.includes("%") ? (v * 100).toFixed(1) + "%" : "$" + v}</td></tr>`).join("")}</tbody></table>
        </details>
      </div>`;
    }).join("");
  },
  todo() {
    const r = reminders(data, today);
    const est = data.debts.filter((d) => d.balance > 0 && d.aprSource !== "actual");
    const prep = toUpdate(data, today);
    return `
      ${prep.length ? `<div class="card"><h2>Update before it\u2019s due</h2>
        <p class="muted small">These change every time, so the plans have an estimate. Enter the real amount when the bill or statement is out, so it isn\u2019t a surprise.</p>
        <div class="list">${toUpdateRows(prep)}</div></div>` : ""}
      <div class="card"><h2>Open items (${data.notes.filter((i) => !i.done).length})</h2>
        <div class="list">${data.notes.filter((i) => !i.done).map((i) => noteRow(i)).join("") || '<p class="muted">Nothing open.</p>'}</div>
        <div class="controls">${addBtn("note", "+ Add a to-do", null, "Add a to-do")}</div>
      ${data.notes.some((i) => i.done) ? `<details class="notes"><summary>Done (${data.notes.filter((i) => i.done).length})</summary><div class="list">${data.notes.filter((i) => i.done).map((i) => noteRow(i)).join("")}</div></details>` : ""}</div>
      <div class="card"><h2>Still estimated</h2><ul class="plain">
        ${est.map((d) => `<li>${esc(d.name)}: APR ${pct(d.apr)} (${esc(d.aprSource)})${d.minimum == null ? ", minimum unknown" : ""}</li>`).join("")}
        ${data.bills.filter((b) => b.needsInfo).map((b) => `<li>${esc(b.name)}: ${esc(b.notes)}</li>`).join("")}
      </ul></div>
      ${r.updates.length ? `<div class="card"><h2>Needs updating</h2><ul class="plain">${r.updates.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></div>` : ""}
      <div class="card"><div class="debt-head"><h2>Rules I'm following</h2><button class="ghost small" data-do="settings" data-only="rules" data-title="Rules I\u2019m following">Edit</button></div>
        <ul class="plain">${(data.profile.rules || []).map((x) => `<li>${esc(x)}</li>`).join("") || '<li class="muted">None yet.</li>'}</ul></div>`;
  }
};
const titles = { household: "Household", links: "Linked cards & banks", overview: "Budget", paydays: "Paydays", cashflow: "Cash flow", debts: "Debts", spending: "Spending", more: "More", settings: "Notifications", bills: "Bills & subscriptions", utilities: "Electric & gas", todo: "To-do", accounts: "Accounts", budget: "Income & budget", categories: "Categories & rules" };
const underMore = ["links", "cashflow", "settings", "bills", "utilities", "todo", "accounts", "budget", "categories", "household"];
const noteRow = (i) => `<div class="row"><label class="check-row"><input type="checkbox" data-do="toggle-note" data-id="${esc(i.id)}" data-done="${i.done ? 1 : 0}" ${i.done ? "checked" : ""}><span class="${i.done ? "muted" : ""}">${esc(i.text)}</span></label>
  <div class="row-num">${editBtn("note", i.id)}</div></div>`;
function drawCharts() {
  for (const [id, draw] of charts) {
    const el = document.getElementById(id);
    if (el) draw(el);
  }
}
const PLAN_PAGES = new Set(["overview", "paydays", "debts", "cashflow"]);
function renderFollow(key) {
  const box = document.getElementById("follow");
  const P = plans();
  box.hidden = !P.full || !PLAN_PAGES.has(key);
  box.innerHTML = box.hidden ? "" : [["plan", "Plan"], ["full", "Full pay"]].map(([k, label]) => {
    const on = k === "full" === P.followFull;
    return `<button type="button" class="${on ? "on" : ""} ${k}" aria-pressed="${on}" data-plan="${k}">${label}</button>`;
  }).join("");
  box.querySelectorAll("button").forEach((b) => {
    b.onclick = () => follow(b.dataset.plan);
  });
}
async function follow(which) {
  const was = payload.follow || "plan";
  if (which === was) return;
  const y = window.scrollY;
  payload.follow = which;
  render();
  window.scrollTo(0, y);
  try {
    await api("POST", "/api/follow", { plan: which });
  } catch (e) {
    payload.follow = was;
    render();
    flash(`Couldn\u2019t switch plans: ${e.message}`, true);
  }
}
function render() {
  const name = location.hash.slice(1).split("/")[0] || "overview";
  const key = views[name] ? name : "overview";
  const tab = underMore.includes(key) ? "more" : key;
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + tab));
  document.getElementById("title").textContent = titles[key];
  document.getElementById("back").hidden = !underMore.includes(key);
  renderFollow(key);
  hideTip();
  charts = [];
  document.getElementById("view").innerHTML = views[key]();
  drawCharts();
  const month = document.getElementById("month");
  const q = document.getElementById("q");
  const filter = () => {
    if (location.hash.startsWith("#spending")) location.hash = `spending/${month.value}/${encodeURIComponent(q.value)}`;
  };
  if (month) month.onchange = filter;
  if (q) q.onchange = filter;
  renderPush();
  renderSchedule();
  renderChecks();
  renderHousehold();
  wireLinks();
}
let loadedAt = 0;
let loading = null;
const CODE_FILES = ["index.html", "app.js", "lib/plan.js", "lib/charts.js", "lib/schema.js", "lib/forms.js", "lib/signin.js", "styles.css"];
let codeSig = null;
const codeFingerprint = async () => {
  const texts = await Promise.all(CODE_FILES.map((f) => fetch(f, { cache: "no-store" }).then((r) => r.ok ? r.text() : "")));
  let h = 0;
  for (const c of texts.join("\0")) h = h * 31 + c.charCodeAt(0) | 0;
  return String(h);
};
const syncBanks = () => fetch("/api/plaid/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.ok ? r.json() : null).catch(() => null);
const hasLinks = () => !!data?.links?.items?.length;
const paidOffLogin = (item) => {
  const acc = (data?.links?.accounts || []).filter((a) => a.item_id === item.item_id);
  return acc.length > 0 && acc.every((a) => (a.type === "credit" || a.type === "loan") && a.current != null && a.current < 5e-3);
};
async function refresh({ quiet = false, sync = false } = {}) {
  if (loading) return loading;
  if (document.body.classList.contains("signed-out")) return null;
  if (codeSig) {
    try {
      if (await codeFingerprint() !== codeSig) {
        location.reload();
        return;
      }
    } catch {
    }
  }
  const btn = document.getElementById("refresh");
  btn?.classList.add("spin");
  loading = (async () => {
    try {
      if (sync && hasLinks()) await syncBanks();
      const r = await fetch("/api/data", { cache: "no-store" });
      if (r.status === 401) {
        setTimeout(showSignIn);
        return;
      }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `status ${r.status}`);
      payload = await r.json();
      checks = payload.checks || {};
      data = assemble(payload);
      loadedAt = Date.now();
      const local = localToday();
      today = local < data.profile.asOf ? data.profile.asOf : local;
      const age = daysBetween(data.profile.asOf, today);
      const sending = (data.links?.items || []).filter((i) => !i.others && (i.bankAt || i.syncedAt));
      const owing = sending.filter((i) => !paidOffLogin(i));
      const sent = (owing.length ? owing : sending).map((i) => ({ at: i.bankAt || i.syncedAt, name: i.institution })).sort((a, b) => a.at.localeCompare(b.at));
      const sentText = !sent.length ? "" : sent.length === 1 ? ` \xB7 bank data from ${clock(sent[0].at)}` : ` \xB7 oldest bank data ${clock(sent[0].at)} (${sent[0].name})`;
      document.getElementById("foot").textContent = `Balances as of ${dayLabel(data.profile.asOf)}${age > 0 ? ` (${age} day${age === 1 ? "" : "s"} ago)` : ""}${sentText} \xB7 checked ${new Date(loadedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.`;
      const y = window.scrollY;
      render();
      if (quiet) window.scrollTo(0, y);
    } catch (e) {
      if (!quiet || !data) document.getElementById("view").innerHTML = `<div class="alert bad">Couldn't load data: ${esc(e.message)}</div>`;
    } finally {
      btn?.classList.remove("spin");
      loading = null;
    }
    const asked = data?.links?.syncedAt;
    if (!sync && hasLinks() && (!asked || Date.now() - Date.parse(asked) > 10 * 6e4)) {
      syncBanks().then((r) => {
        if (r?.syncedAt) refresh({ quiet: true });
      });
    }
  })();
  return loading;
}
window.addEventListener("hashchange", () => {
  if (inviteToken()) showSignIn();
  else if (data && !document.body.classList.contains("signed-out")) {
    render();
    window.scrollTo(0, 0);
  }
});
let w = window.innerWidth;
window.addEventListener("resize", () => {
  if (window.innerWidth !== w) {
    w = window.innerWidth;
    drawCharts();
  }
});
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".chart")) hideTip();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - loadedAt > 15e3) refresh({ quiet: true });
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) refresh({ quiet: true });
});
document.getElementById("refresh").onclick = () => refresh({ quiet: true, sync: true });
if (inviteToken()) await showSignIn();
else await refresh();
if (data && new URLSearchParams(location.search).has("oauth_state_id")) {
  location.hash = "links";
  openPlaid({ resume: true });
}
codeFingerprint().then((sig) => {
  codeSig = sig;
}).catch(() => {
});
