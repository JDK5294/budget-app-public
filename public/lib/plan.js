const DAY = 864e5;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const parseDate = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d || 1));
};
const isoDate = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => isoDate(new Date(parseDate(s).getTime() + n * DAY));
const daysBetween = (a, b) => Math.round((parseDate(b) - parseDate(a)) / DAY);
const addMonths = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return isoDate(d).slice(0, 7);
};
const monthsBetween = (a, b) => {
  const [y1, m1] = a.split("-").map(Number);
  const [y2, m2] = b.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
};
const daysInMonth = (y, m0) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
const round2 = (n) => Math.round(n * 100) / 100;
const money = (n) => {
  if (n == null || Number.isNaN(n)) return "\u2014";
  const cents = Math.round(Math.abs(n) * 100);
  const digits = cents % 100 === 0 ? 0 : 2;
  return (n < 0 && cents ? "-" : "") + "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
};
const pct = (n) => n == null ? "\u2014" : (n * 100).toFixed(2) + "%";
const monthLabel = (ym) => parseDate(ym.length === 7 ? ym + "-01" : ym).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const dayLabel = (s) => parseDate(s).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const weekdayOf = (s) => WEEKDAYS[parseDate(s).getUTCDay()];
function dueDateIn(ym, dueDay) {
  const [y, m] = ym.split("-").map(Number);
  const dim = daysInMonth(y, m - 1);
  const d = dueDay === "last" ? dim : Math.min(dueDay, dim);
  return `${ym}-${String(d).padStart(2, "0")}`;
}
const PER_YEAR = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };
const GAP = { weekly: 7, biweekly: 14, semimonthly: 16, monthly: 31 };
const incomesOf = (profile) => (profile.incomes || (profile.pay?.amount ? [{ id: "pay", name: "Paycheck", ...profile.pay }] : [])).filter((i) => i.amount > 0);
const monthlyIncome = (profile) => incomesOf(profile).reduce((s, i) => s + (i.amount + (i.vacationFrom && i.vacation > 0 ? i.vacation : 0)) * (PER_YEAR[i.frequency] || 52) / 12, 0);
const weekStartOf = (profile) => profile.weekStart || incomesOf(profile).find((i) => ["weekly", "biweekly", void 0].includes(i.frequency) && i.weekday)?.weekday || "Sunday";
function paychecks(profile, from, to) {
  const out = [];
  for (const inc of incomesOf(profile)) {
    const freq = inc.frequency || "weekly";
    const start = inc.firstPayDate && inc.firstPayDate > from ? inc.firstPayDate : from;
    const late = new Set(inc.lateOn || []);
    const back = inc.vacationFrom && inc.vacation > 0 ? vacationBack(inc, from, to) : null;
    const add = (date) => {
      const first = date === inc.firstPayDate && inc.firstPayAmount;
      const amount = first ? inc.firstPayAmount : inc.amount;
      const vacationPay = back?.get(date) || 0;
      out.push({
        date,
        amount: vacationPay ? round2(amount + vacationPay) : amount,
        account: inc.account || null,
        name: inc.name || "Paycheck",
        owner: inc._owner,
        estimated: !!first,
        ...inc.leadDays ? { expectedOn: addDays(date, -inc.leadDays) } : {},
        ...late.has(date) ? { late: date } : {},
        ...vacationPay ? { vacationPay } : {},
        // (The deposit that was this payday's paycheck, once one was: see withActualPay.)
        ...inc.inOn ? { deposit: inc.inOn[date] || null } : {}
      });
    };
    if (freq === "weekly" || freq === "biweekly") {
      let d = start;
      if (freq === "biweekly" && inc.firstPayDate) {
        d = inc.firstPayDate;
        while (d < from) d = addDays(d, 14);
      } else {
        while (parseDate(d).getUTCDay() !== WEEKDAYS.indexOf(inc.weekday)) d = addDays(d, 1);
      }
      for (; d <= to; d = addDays(d, GAP[freq])) add(d);
    } else {
      const days = (inc.days || []).slice(0, freq === "monthly" ? 1 : 2);
      for (let ym = start.slice(0, 7); ym <= to.slice(0, 7); ym = addMonths(ym, 1)) {
        for (const day of days) {
          const d = dueDateIn(ym, day);
          if (d >= start && d <= to) add(d);
        }
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
const fundRuns = new WeakMap();
function vacationBack(inc, from, to) {
  const known = fundRuns.get(inc);
  if (known && known.to >= to) return known.back;
  const until = [to, addDays(inc.vacationFrom, 400)].sort()[1];
  const keep = inc.vacationKeep > 0 ? inc.vacationKeep : 0;
  const days = paychecks({ incomes: [{ ...inc, vacationFrom: null }] }, inc.vacationFrom, addDays(until, 31)).map((c) => c.date);
  const bills = (inc.vacationOut || []).filter((b) => b.date > inc.vacationFrom).sort((a, b) => a.date.localeCompare(b.date));
  const back = new Map();
  let fund = keep;
  for (let m = addMonths(inc.vacationFrom.slice(0, 7), 1), i = 0, j = 0; `${m}-01` <= until; m = addMonths(m, 1)) {
    const first = `${m}-01`;
    for (; i < days.length && days[i] < first; i++) fund = round2(fund + inc.vacation);
    for (; j < bills.length && bills[j].date <= first; j++) fund = round2(fund - bills[j].amount);
    const amount = round2(fund - keep);
    if (!(amount > 0) || i >= days.length) continue;
    fund = keep;
    back.set(days[i], round2((back.get(days[i]) || 0) + amount));
  }
  fundRuns.set(inc, { to: until, back });
  return back;
}
const fromFund = (b) => !!b.fromVacation;
function fullPayData(data, today) {
  const incomes = data.profile.incomes || [];
  if (!incomes.some((i) => i.fullAmount > 0 || i.vacation > 0)) return null;
  const funds = incomes.filter((i) => i.vacation > 0);
  const fundOf = (b) => funds.find((i) => i._owner && i._owner === b._owner) || funds[0];
  const out = new Map(funds.map((i) => [i, []]));
  const last = addDays(today, 7 * 366);
  for (const b of funds.length ? (data.bills || []).filter(fromFund) : []) {
    for (const { date, ym } of billDueDates(b, today.slice(0, 7), last.slice(0, 7))) {
      if (date > today && date <= last) out.get(fundOf(b)).push({ date, amount: billAmountOn(b, date, ym, data.utilities || {}).amount });
    }
  }
  return { ...data, profile: { ...data.profile, incomes: incomes.map((i) => ({
    ...i,
    ...i.fullAmount > 0 ? { amount: i.fullAmount } : {},
    ...i.vacation > 0 ? { vacationFrom: today, ...out.get(i).length ? { vacationOut: out.get(i) } : {} } : {}
  })) } };
}
function payDays(profile, from, n) {
  const gaps = incomesOf(profile).map((i) => GAP[i.frequency || "weekly"] || 7);
  if (!gaps.length) return [];
  const byDate = new Map();
  for (const c of paychecks(profile, from, addDays(from, n * Math.min(...gaps) + 62))) {
    const day = byDate.get(c.date) || byDate.set(c.date, { date: c.date, pay: 0, checks: [] }).get(c.date);
    day.pay = round2(day.pay + c.amount);
    day.checks.push(c);
  }
  return [...byDate.values()].slice(0, n);
}
const depositFor = (data, c, size, asOf, used, before = 3, after = 3) => (data.transactions || []).find((x) => !used.has(x.id) && x.amount > 0 && x.amount >= size / 2 && x.category !== "Transfer" && x.account === (c.account || "main") && x.date >= addDays(c.date, -before) && x.date <= addDays(c.date, after) && x.date <= asOf);
const watchedAccounts = (profile) => new Set((profile.accounts || []).filter((a) => a.live && !a._limited).map((a) => a.id));
function paycheckIn(data, c, asOf, used = new Set()) {
  if (c.deposit !== void 0) return c.deposit && c.deposit.date <= c.date && c.deposit.date <= asOf && !used.has(c.deposit.id) ? c.deposit : null;
  return depositFor(data, c, c.amount - (c.vacationPay || 0), asOf, used, 3, 0);
}
function earlyPaychecks(data, checks, asOf) {
  const used = new Set();
  const out = new Map();
  const watched = watchedAccounts(data.profile);
  for (const c of checks) {
    if (c.date < asOf || c.date === asOf && !watched.has(c.account || "main") || addDays(c.date, -3) > asOf) continue;
    const t = paycheckIn(data, c, asOf, used);
    if (t) {
      used.add(t.id);
      out.set(c, t);
    }
  }
  return out;
}
function withActualPay(data) {
  const incomes = data.profile.incomes;
  if (!incomes?.length) return data;
  const asOf = data.profile.asOf;
  const watched = watchedAccounts(data.profile);
  const used = new Set();
  const matched = new Set();
  const tx = data.transactions || [];
  const out = incomes.map((inc) => {
    const got = [];
    const lands = [];
    for (const c of paychecks({ incomes: [inc] }, addDays(asOf, -150), addDays(asOf, 3))) {
      const t = depositFor(data, c, inc.amount, asOf, used);
      if (t) {
        used.add(t.id);
        got.push(t);
        lands.push(Math.max(0, daysBetween(t.date, c.date)));
      }
    }
    let rec = inc;
    if (got.length) {
      const early = lands.slice(-3).sort((x, y) => x - y);
      const leadDays = early.length >= 2 ? early[early.length === 3 ? 1 : 0] : 0;
      const last = got.slice(-4);
      const sorted = last.map((t) => t.amount).sort((x, y) => x - y);
      const half = sorted.length >> 1;
      const amount = round2(sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2);
      rec = {
        ...inc,
        amount,
        entered: inc.amount,
        actual: { count: last.length, lastOn: got[got.length - 1].date, lastAmount: got[got.length - 1].amount },
        ...leadDays ? { leadDays } : {}
      };
    }
    const since = tx.reduce((m, t) => t.account === (inc.account || "main") && t.date < m ? t.date : m, asOf);
    const inOn = {};
    for (const c of paychecks({ incomes: [rec] }, addDays(since, -3), addDays(asOf, 3))) {
      const t = depositFor(data, c, c.amount, asOf, matched);
      if (t) {
        matched.add(t.id);
        inOn[c.date] = { id: t.id, date: t.date, amount: t.amount, account: t.account };
      }
    }
    const lateOn = got.length && watched.has(inc.account || "main") ? paychecks({ incomes: [rec] }, addDays(asOf, -3), asOf).filter((c) => !inOn[c.date]).map((c) => c.date) : [];
    return { ...rec, inOn, ...lateOn.length ? { lateOn } : {} };
  });
  return { ...data, profile: { ...data.profile, incomes: out } };
}
function parseCSV(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = [];
    let cur = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (c === '"') quoted = false;
        else cur += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") {
        cells.push(cur);
        cur = "";
      } else cur += c;
    }
    cells.push(cur);
    rows.push(cells);
  }
  const [head, ...body] = rows;
  return body.map((r) => {
    const o = Object.fromEntries(head.map((h, i) => [h, r[i]]));
    o.amount = Number(o.amount);
    return o;
  });
}
const billMonthly = (b) => b.amount / (b.everyMonths || 1);
function budget(data) {
  const { profile, bills, debts } = data;
  const income = monthlyIncome(profile);
  const vacationIn = incomesOf(profile).some((i) => i.vacationFrom && i.vacation > 0);
  const billsTotal = bills.filter((b) => vacationIn || !fromFund(b)).reduce((s, b) => s + billMonthly(b), 0);
  const debtPayments = debts.filter((d) => d.balance > 0).reduce((s, d) => s + d.payment, 0);
  const everyday = profile.weeklyEveryday != null ? profile.weeklyEveryday * 52 / 12 : Object.values(profile.everyday || {}).reduce((s, v) => s + v, 0);
  const leftover = income - billsTotal - debtPayments - everyday;
  return {
    income: round2(income),
    bills: round2(billsTotal),
    debtPayments: round2(debtPayments),
    everyday: round2(everyday),
    totalSpending: round2(billsTotal + debtPayments + everyday),
    leftover: round2(leftover),
    // Money available each month for the emergency fund plus all debt payments.
    pool: round2(leftover + debtPayments)
  };
}
const cashInBank = (profile) => round2(profile.accounts.reduce((s, a) => s + a.balance, 0));
const emergencyFundNow = (profile) => Math.max(0, Math.min(profile.emergencyFund.target, cashInBank(profile)));
const totals = (debts) => ({
  all: round2(debts.reduce((s, d) => s + d.balance, 0)),
  cards: round2(debts.filter((d) => d.type === "card").reduce((s, d) => s + d.balance, 0))
});
function payoffRanker(debts) {
  const apr = Object.fromEntries(debts.map((d) => [d.id, d.apr || 0]));
  return (d) => d.payBefore && apr[d.payBefore] != null ? apr[d.payBefore] + 1e-4 : d.payBeforeApr ?? d.apr ?? 0;
}
function payoffOrder(debts) {
  const rank = payoffRanker(debts);
  return debts.filter((d) => d.balance > 0).sort((a, b) => rank(b) - rank(a) || a.balance - b.balance);
}
function payoffPlan(data, { startMonth, maxMonths = 120 } = {}) {
  const b = budget(data);
  const start = startMonth || addMonths(data.profile.asOf.slice(0, 7), 1);
  const payoffRank = payoffRanker(data.debts);
  const debts = data.debts.filter((d) => d.balance > 0).map((d) => ({ id: d.id, name: d.name, apr: d.apr || 0, rank: payoffRank(d), payment: d.payment || 0, start: d.balance, bal: d.balance, interest: 0, paidOff: null }));
  const order = [...debts].sort((x, y) => y.rank - x.rank || x.bal - y.bal);
  const efTarget = data.profile.emergencyFund.target;
  let ef = emergencyFundNow(data.profile);
  let efFull = ef >= efTarget ? "now" : null;
  const months = [];
  for (let i = 0; i < maxMonths && debts.some((d) => d.bal > 0); i++) {
    const month = addMonths(start, i);
    let pool = b.pool;
    const paid = {};
    for (const d of debts) {
      if (d.bal <= 0) continue;
      const int = round2(d.bal * d.apr / 12);
      d.bal = round2(d.bal + int);
      d.interest = round2(d.interest + int);
      const pay = Math.min(d.payment, d.bal);
      d.bal = round2(d.bal - pay);
      pool -= pay;
      paid[d.id] = pay;
    }
    if (ef < efTarget) {
      const put = Math.max(0, Math.min(efTarget - ef, pool));
      ef = round2(ef + put);
      pool -= put;
      if (ef >= efTarget) efFull = month;
    }
    for (const d of order) {
      if (pool <= 5e-3) break;
      if (d.bal <= 0) continue;
      const x = Math.min(pool, d.bal);
      d.bal = round2(d.bal - x);
      pool -= x;
      paid[d.id] = round2((paid[d.id] || 0) + x);
    }
    for (const d of debts) if (d.bal <= 5e-3 && !d.paidOff) {
      d.bal = 0;
      d.paidOff = month;
    }
    months.push({ month, paid, balances: Object.fromEntries(debts.map((d) => [d.id, d.bal])), total: round2(debts.reduce((s, d) => s + d.bal, 0)), ef });
  }
  const done = debts.every((d) => d.paidOff);
  return {
    pool: b.pool,
    start,
    efTarget,
    efFull,
    order: order.map((o) => debts.find((d) => d.id === o.id)),
    months,
    debtFree: done ? months.length ? months[months.length - 1].month : addMonths(start, -1) : null,
    totalInterest: round2(debts.reduce((s, d) => s + d.interest, 0))
  };
}
function billAmountOn(bill, date, ym, utilities) {
  if (bill.billFor === date && bill.billAmount != null) return { amount: round2(bill.billAmount * (bill._share ?? 1)), estimated: false };
  const u = utilityAmount(bill, ym, utilities);
  return bill.utility ? u : { ...u, estimated: !!(bill.averaged || bill.estimated) };
}
function utilityAmount(bill, ym, utilities) {
  const u = bill.utility && utilities?.[bill.utility];
  if (!u) return { amount: bill.amount, estimated: false };
  const usageMonth = addMonths(ym, -(u.payMonthOffset || 0));
  const m = u.months[usageMonth];
  if (m) return { amount: round2(m.amount * (bill._share ?? 1)), estimated: !m.actual };
  const lastYear = u.months[addMonths(usageMonth, -12)];
  if (lastYear) return { amount: round2(lastYear.amount * (lastYear.actual ? u.level || 1 : 1) * (bill._share ?? 1)), estimated: true };
  return { amount: bill.amount, estimated: true };
}
function utilityLevel(u) {
  const months = u.months || {};
  const keys = Object.keys(months).sort();
  const estimateOf = (x) => x.actual ? x.estimate : x.estimate ?? x.amount;
  const baseOf = (m) => {
    if (months[m].estimate > 0) return months[m].estimate;
    const other = keys.find((k) => k !== m && k.slice(5) === m.slice(5) && !months[k].actual && estimateOf(months[k]) > 0);
    if (other) return estimateOf(months[other]);
    const before = months[addMonths(m, -12)];
    return before?.amount > 0 ? before.amount : null;
  };
  const real = keys.filter((m) => months[m].actual && baseOf(m)).slice(-3);
  if (!real.length) return u;
  const ratio = real.reduce((s, m) => s + months[m].amount, 0) / real.reduce((s, m) => s + baseOf(m), 0);
  const level = Math.round(Math.min(1.5, Math.max(0.6, 1 + (ratio - 1) * (real.length / 3))) * 1e3) / 1e3;
  const ahead = level === 1 ? months : Object.fromEntries(keys.map((m) => [m, months[m].actual ? months[m] : { ...months[m], amount: round2(estimateOf(months[m]) * level), estimate: estimateOf(months[m]) }]));
  return { ...u, months: ahead, level, levelFrom: real.map((m) => ({ month: m, amount: months[m].amount, estimate: baseOf(m) })) };
}
function billDueDates(bill, firstMonth, lastMonth) {
  const out = [];
  for (let ym = firstMonth; ym <= lastMonth; ym = addMonths(ym, 1)) {
    if ((bill.everyMonths || 1) > 1 && monthsBetween(bill.nextDue.slice(0, 7), ym) % bill.everyMonths !== 0) continue;
    for (const day of bill.dueDays) out.push({ date: dueDateIn(ym, day), ym });
  }
  return out;
}
function cashEvents(data, from, to) {
  const { profile, bills, debts, utilities } = data;
  const out = [];
  const expected = (c) => c.expectedOn && c.expectedOn > from && c.expectedOn < c.date ? c.expectedOn : c.date;
  const pay = paychecks(profile, from, addDays(to, 3)).filter((c) => expected(c) <= to);
  if (from <= profile.asOf) {
    for (const c of paychecks(profile, addDays(from, -3), addDays(from, -1))) if (c.late) pay.push({ ...c, date: from });
  }
  const early = earlyPaychecks(data, pay, from);
  for (const c of pay) {
    if (early.has(c)) continue;
    const on = expected(c);
    out.push({
      date: on,
      kind: "pay",
      name: c.name,
      amount: c.amount,
      account: c.account || "main",
      estimated: c.estimated,
      owner: c.owner,
      ...on !== c.date ? { payday: c.date } : {},
      ...c.late ? { lateIn: c.late } : {}
    });
  }
  const firstMonth = from.slice(0, 7);
  const lastMonth = to.slice(0, 7);
  const inRange = (date) => date > from && date <= to;
  const now = addDays(profile.asOf, 1);
  const lateIn = (l) => l.date <= from && inRange(now);
  for (const debt of debts) {
    if (!(debt.balance > 0) || debt.dueDay == null) continue;
    let left = debt.balance;
    for (const l of debt.late || []) {
      if (!lateIn(l)) continue;
      const amt = Math.min(debt.payment, left);
      if (!l.cardPaid) left -= amt;
      out.push({ date: now, late: l.date, cardPaid: !!l.cardPaid, kind: "debt", id: debt.id, name: debt.name, amount: -amt, autopay: debt.autopay, account: debt.paidFrom, estimated: !!debt.dueDayEstimated, share: debt._share });
    }
    for (let ym = firstMonth; ym <= lastMonth && left > 0; ym = addMonths(ym, 1)) {
      const date = dueDateIn(ym, debt.dueDay);
      if (!inRange(date) || debt.paidOn?.[date]) continue;
      const amt = Math.min(debt.payment, left);
      left -= amt;
      out.push({ date, kind: "debt", id: debt.id, name: debt.name, amount: -amt, autopay: debt.autopay, account: debt.paidFrom, estimated: !!debt.dueDayEstimated, share: debt._share });
    }
  }
  for (const bill of bills) {
    if (fromFund(bill)) continue;
    for (const l of bill.late || []) {
      if (!lateIn(l)) continue;
      const { amount, estimated } = billAmountOn(bill, l.date, l.date.slice(0, 7), utilities);
      out.push({ date: now, late: l.date, kind: "bill", id: bill.id, name: bill.name, amount: -amount, autopay: bill.autopay, account: bill.paidFrom, estimated, share: bill._share });
    }
    for (const { date, ym } of billDueDates(bill, firstMonth, lastMonth)) {
      if (!inRange(date) || bill.paidOn?.[date]) continue;
      const { amount, estimated } = billAmountOn(bill, date, ym, utilities);
      out.push({ date, kind: "bill", id: bill.id, name: bill.name, amount: -amount, autopay: bill.autopay, account: bill.paidFrom, estimated, share: bill._share });
    }
  }
  const order = { pay: 0, debt: 1, bill: 1 };
  out.sort((a, b) => a.date.localeCompare(b.date) || !!b.late - !!a.late || order[a.kind] - order[b.kind]);
  let bal = profile.accounts.reduce((s, a) => s + a.balance, 0);
  for (const e of out) {
    bal = round2(bal + e.amount);
    e.balance = bal;
    e.short = bal < 0;
  }
  return out;
}
function spendingWeek(data, today) {
  const { profile } = data;
  const weekday = WEEKDAYS.indexOf(weekStartOf(profile));
  let start = today;
  while (parseDate(start).getUTCDay() !== weekday) start = addDays(start, -1);
  let end = addDays(start, 6);
  const watched = watchedAccounts(profile);
  const cameIn = (payday) => {
    let on = null;
    for (const c of paychecks(profile, payday, payday)) {
      if (!watched.has(c.account || "main")) continue;
      const t = paycheckIn(data, c, profile.asOf);
      if (t && (!on || t.date < on)) on = t.date;
    }
    return on;
  };
  let early = null;
  let weekOf = start;
  const next = addDays(start, 7);
  const nextIn = cameIn(next);
  if (nextIn && nextIn <= today) {
    start = nextIn;
    end = addDays(next, 6);
    early = nextIn;
    weekOf = next;
  } else {
    const thisIn = cameIn(start);
    if (thisIn && thisIn < start) start = early = thisIn;
  }
  const cats = new Set([...profile.everydayCategories || [], "Private", PENDING_BUY]);
  const tx = data.transactions.filter((t) => t.date >= start && t.date <= end && cats.has(t.category) && !t.forBill && !t.forDebt);
  const acct = (profile.accounts || []).find((a) => a.id === (profile.everydayAccount || incomesOf(profile)[0]?.account || "main"));
  const listed = acct ? -data.transactions.filter((t) => t.account === acct.id && t.pending && t.amount < 0).reduce((s, t) => s + t.amount, 0) : 0;
  const held = acct?.held > 0 && acct.live && !acct._limited && start <= profile.asOf && profile.asOf <= end ? round2(Math.max(0, acct.held - listed)) : 0;
  const spent = round2(held - tx.reduce((s, t) => s + t.amount, 0));
  const allowance = round2(profile.weeklyEveryday || 0);
  const lead = incomesOf(profile).find((i) => ["weekly", "biweekly", void 0].includes(i.frequency) && i.weekday === weekStartOf(profile))?.leadDays || 0;
  const nextOn = lead && addDays(end, 1 - lead) > today ? addDays(end, 1 - lead) : null;
  return {
    start,
    end,
    weekOf,
    allowance,
    spent,
    left: round2(allowance - spent),
    tx,
    daysLeft: nextOn ? daysBetween(today, nextOn) : daysBetween(today, end) + 1,
    ...nextOn ? { nextOn } : {},
    ...early ? { cameIn: early } : {},
    ...held ? { held } : {}
  };
}
function lastWeekLeft(data, sw) {
  const { profile } = data;
  const prev = spendingWeek(data, addDays(sw.start, -1));
  const end = addDays(sw.start, -1);
  const tx = data.transactions || [];
  if (!tx.some((t) => t.date <= prev.start)) return 0;
  const cats = new Set([...profile.everydayCategories || [], "Private", PENDING_BUY]);
  const spent = -tx.filter((t) => t.date >= prev.start && t.date <= end && cats.has(t.category) && !t.forBill && !t.forDebt).reduce((x, t) => x + t.amount, 0);
  return round2(Math.max(0, (profile.weeklyEveryday || 0) - spent));
}
const SET_ASIDE_DAYS = 30;
const SET_ASIDE_MIN = 100;
function nextOccurrence(b, from) {
  const day = Number(b.nextDue.slice(8));
  let due = b.nextDue;
  for (let k = 1; due < from; k++) due = dueDateIn(addMonths(b.nextDue.slice(0, 7), k * (b.everyMonths || 1)), day);
  return due;
}
function setAsideBefore(profile, amount, due, before) {
  const days = payDays(profile, addDays(due, -(SET_ASIDE_DAYS + 31)), 20).map((p) => p.date).filter((d) => d < due);
  const cover = days[days.length - 1];
  const savers = days.filter((d) => d < cover && daysBetween(d, due) <= SET_ASIDE_DAYS);
  const done = savers.filter((d) => d < before).length;
  return savers.length ? round2(amount * done / savers.length) : 0;
}
const GONE_DAYS = 6;
function goneBy(data) {
  const { profile } = data;
  const asOf = profile.asOf;
  const watched = watchedAccounts(profile);
  const checks = paychecks(profile, addDays(asOf, -GONE_DAYS), asOf);
  const last = checks[checks.length - 1]?.date;
  if (!last || last === asOf) return null;
  return checks.filter((c) => c.date === last).every((c) => watched.has(c.account || "main") && c.deposit && c.deposit.date <= asOf) ? last : null;
}
const stepKeys = (p) => [...p.moves.map((m) => `move-${m.id}`), ...p.transfers.map((t) => `xfer-${t.id}`), ...p.extras.map((x) => `extra-${x.id}`)];
function stepsDone(p, day) {
  const ticked = (k) => day?.[k] != null && (typeof day[k] === "number" || day[k].amount != null);
  if (stepKeys(p).every(ticked)) return true;
  const last = Object.values(day || {}).filter((v) => v && typeof v === "object" && Array.isArray(v.steps)).sort((a, b) => String(a.at || a.on).localeCompare(String(b.at || b.on))).pop();
  return !!last && last.steps.every(ticked);
}
function paydayPlan(data, today, count = 8) {
  const gone = goneBy(data);
  if (gone) {
    const first = planPaydays(data, today, 4, gone);
    const p = first.paydays.find((x) => x.wentBy);
    const day = checksFor(data, gone);
    if (p && (!stepsDone(p, day) || Object.values(day).some((v) => v?.on === today))) return count === 4 ? first : planPaydays(data, today, count, gone);
  }
  return planPaydays(data, today, count, null);
}
function checksFor(data, date) {
  const moved = Object.entries(data.checks || {}).filter(([day]) => day !== date && Math.abs(daysBetween(day, date)) <= 3 && !paychecks(data.profile, day, day).length);
  return Object.assign({}, ...moved.map(([, saved]) => saved), data.checks?.[date] || {});
}
function planPaydays(data, today, count, gone) {
  const { profile } = data;
  let schedule = payDays(profile, gone && gone < addDays(profile.asOf, -3) ? gone : addDays(profile.asOf, -3), count + 9);
  const early = earlyPaychecks(data, schedule.flatMap((p) => p.checks), profile.asOf);
  for (const c of gone && schedule.find((p) => p.date === gone)?.checks || []) if (c.deposit) early.set(c, c.deposit);
  schedule = schedule.filter((p) => p.date > profile.asOf || p.checks.some((c) => c.late || early.has(c))).slice(0, count + 6);
  let cameEarly = 0;
  if (early.size) {
    schedule = schedule.map((p) => {
      if (!p.checks.some((c) => early.has(c))) return p;
      const checks = p.checks.map((c) => early.has(c) ? { ...c, amount: early.get(c).amount, expected: c.amount, cameOn: early.get(c).date } : c);
      return {
        ...p,
        checks,
        pay: round2(checks.reduce((x, c) => x + c.amount, 0)),
        early: checks.some((c) => c.cameOn && c.cameOn < p.date),
        cameIn: true,
        ...p.date === gone ? { wentBy: true } : {}
      };
    });
    cameEarly = round2([...early.values()].reduce((x, t) => x + t.amount, 0));
  }
  const first = schedule[0]?.date || addDays(profile.asOf, 31);
  const bal = Object.fromEntries(data.debts.map((d) => [d.id, d.balance]));
  const debtById = Object.fromEntries(data.debts.map((d) => [d.id, d]));
  const debtEvents = [];
  const lastPaid = {};
  const paying = (id, date) => {
    if (!lastPaid[id] || date > lastPaid[id]) lastPaid[id] = date;
  };
  const interest = {};
  const charged = [];
  let interestThrough = profile.asOf.slice(0, 7);
  const addInterestThrough = (date) => {
    for (let m = addMonths(interestThrough, 1); m <= date.slice(0, 7); m = addMonths(m, 1)) {
      let total = 0;
      for (const d of data.debts) {
        if (!(bal[d.id] > 0) || !d.apr) continue;
        const int = round2(bal[d.id] * d.apr / 12);
        bal[d.id] = round2(bal[d.id] + int);
        interest[d.id] = round2((interest[d.id] || 0) + int);
        charged.push({ date: m + "-01", id: d.id, delta: int });
        total += int;
      }
      if (total) debtEvents.push({ date: m + "-01", delta: round2(total), what: "interest" });
      interestThrough = m;
    }
  };
  const avalanche = payoffOrder(data.debts);
  const firstPlanned = schedule[0]?.date || addDays(profile.asOf, 1);
  const sinking = data.bills.filter((b) => (b.everyMonths || 1) > 1 && b.nextDue && b.amount >= SET_ASIDE_MIN && !fromFund(b)).map((b) => {
    const due = nextOccurrence(b, addDays(profile.asOf, 1));
    const spent = b.spentToward && b.billFor === due ? b.spentToward : 0;
    return {
      id: b.id,
      name: b.name,
      amount: round2(Math.max(0, b.amount - spent)),
      full: b.amount,
      nextDue: b.nextDue,
      everyMonths: b.everyMonths,
      due,
      saved: round2(Math.max(0, setAsideBefore(profile, b.amount, due, firstPlanned) - spent)),
      account: b.paidFrom,
      ...spent ? { spent } : {}
    };
  });
  const efTarget = profile.emergencyFund.target;
  const efFloor = profile.emergencyFund.floor ?? efTarget;
  const buffer = profile.emergencyFund.buffer?.amount || 0;
  const bufferAcct = profile.emergencyFund.buffer?.account || incomesOf(profile)[0]?.account || "main";
  const cushionTarget = efTarget + buffer;
  const roundTo = profile.roundTo || 0.01;
  const roundUp = (x) => round2(Math.ceil(x / roundTo - 1e-9) * roundTo);
  const roundDown = (x) => round2(Math.floor(x / roundTo + 1e-9) * roundTo);
  const itemsBetween = (from, to) => cashEvents(data, addDays(from, -1), to).filter((e) => (e.kind === "bill" || e.kind === "debt") && e.date >= from && e.date <= to).flatMap((e) => {
    if (e.kind === "debt") {
      const left = bal[e.id];
      if (!(left > 0)) return [];
      const amt = round2(Math.min(-e.amount, left));
      if (!e.cardPaid) {
        bal[e.id] = round2(left - amt);
        debtEvents.push({ date: e.date, delta: -amt, what: e.name, id: e.id });
        paying(e.id, e.date);
      }
      return [{ ...e, amount: -amt }];
    }
    const sf = sinking.find((x) => x.id === e.id);
    return [{ ...e, fromSetAside: !!sf }];
  });
  const planned = new Set(schedule.slice(0, Math.max(0, Math.min(count, schedule.length - 1))).map((p) => p.date));
  const doneExtras = (data.done || []).filter((x) => x.kind === "extra" && planned.has(x.payday) && bal[x.to] != null);
  for (const x of doneExtras) bal[x.to] = round2(bal[x.to] + x.amount);
  const paidAhead = round2(doneExtras.reduce((t, x) => t + x.amount, 0));
  const sw = spendingWeek(data, profile.asOf);
  const weekStarted = !!schedule[0] && schedule[0].date === sw.weekOf && sw.start <= profile.asOf && !!schedule[1];
  const firstSpending = weekStarted ? round2((profile.weeklyEveryday || 0) * daysBetween(schedule[0].date, schedule[1].date) / 7) : 0;
  const spentAhead = weekStarted ? round2(firstSpending - Math.max(0, sw.left)) : 0;
  const beforeItems = itemsBetween(addDays(profile.asOf, 1), first);
  const setAsideIds = new Set(data.bills.filter((b) => (b.everyMonths || 1) > 1 && b.nextDue && b.amount >= SET_ASIDE_MIN && !fromFund(b)).map((b) => b.id));
  const cashIds = new Set((profile.accounts || []).map((a) => a.id));
  const paidSince = !gone ? [] : (data.transactions || []).filter((t) => t.date > gone && t.date <= profile.asOf && t.amount < 0 && cashIds.has(t.account) && !t.step && (t.forBill ? !setAsideIds.has(t.forBill) : !!t.forDebt)).map((t) => ({
    date: t.date,
    kind: t.forBill ? "bill" : "debt",
    id: t.forBill || t.forDebt,
    name: (t.forBill ? data.bills.find((b) => b.id === t.forBill) : data.debts.find((x) => x.id === t.forDebt))?.name || t.description,
    amount: t.amount,
    account: t.account,
    paid: true
  }));
  const cash = round2(cashInBank(profile) - cameEarly + paidAhead + spentAhead - paidSince.reduce((x, e) => x + e.amount, 0));
  const spendLeftBefore = sw.end < first ? Math.max(0, sw.left) : 0;
  const setAside = sinking.filter((sf) => sf.saved > 5e-3 && sf.due > first).map((sf) => ({ name: sf.name, amount: sf.saved, due: sf.due }));
  const setAsideTotal = round2(setAside.reduce((t, x) => t + x.amount, 0));
  let cushion = round2(cash - beforeItems.reduce((s, e) => s - e.amount, 0) - spendLeftBefore - setAsideTotal);
  const unspent = weekStarted ? round2(Math.min(Math.max(0, cushion), lastWeekLeft(data, sw))) : 0;
  cushion = round2(cushion - unspent);
  const before = { from: addDays(profile.asOf, 1), to: first, cash, items: beforeItems, spendLeft: spendLeftBefore, setAside, unspent, cashAfter: cushion };
  let bufferHave = round2(Math.max(0, Math.min(buffer, cushion)));
  const payAcct0 = schedule[0]?.checks[0]?.account || "main";
  const acctOf0 = (a) => a || payAcct0;
  const free = {};
  if (schedule[0]) {
    const spendAcct0 = acctOf0(profile.everydayAccount);
    const efAcct0 = acctOf0(profile.emergencyFund.account);
    const used = new Set([
      spendAcct0,
      efAcct0,
      acctOf0(bufferAcct),
      ...beforeItems.map((e) => acctOf0(e.account)),
      ...sinking.map((sf) => acctOf0(sf.account)),
      ...data.bills.filter((b) => !fromFund(b)).map((b) => acctOf0(b.paidFrom)),
      ...data.debts.filter((d) => d.balance > 0).map((d) => acctOf0(d.paidFrom))
    ]);
    const surplus0 = round2(Math.max(0, cushion - cushionTarget));
    const steps0 = (data.done || []).filter((x) => x.payday === schedule[0].date && x.kind !== "extra");
    const undo = {};
    for (const s of steps0) {
      undo[s.to] = (undo[s.to] || 0) + s.amount;
      undo[s.from] = (undo[s.from] || 0) - s.amount;
    }
    const cameOn = schedule[0].checks.map((c) => c.cameOn).filter(Boolean).sort()[0];
    if (cameOn) {
      const claimed = steps0.flatMap((s) => [{ acct: s.to, amount: s.amount }, { acct: s.from, amount: -s.amount }]);
      for (const t of data.transactions || []) {
        if (t.category !== "Transfer" || t.date < cameOn || t.date > profile.asOf) continue;
        const k = claimed.findIndex((c) => c.acct === t.account && Math.abs(c.amount - t.amount) <= 1);
        if (k >= 0) claimed.splice(k, 1);
        else undo[t.account] = (undo[t.account] || 0) + t.amount;
      }
    }
    for (const a of profile.accounts || []) {
      if (a._limited || a.id === payAcct0 || !used.has(a.id)) continue;
      let f = a.balance - (undo[a.id] || 0);
      for (const t of early.values()) if (t.account === a.id) f -= t.amount;
      for (const x of doneExtras) if (x.from === a.id) f += x.amount;
      if (a.id === spendAcct0) f += spentAhead - spendLeftBefore;
      for (const e of beforeItems) if (acctOf0(e.account) === a.id) f += e.amount;
      for (const e of paidSince) if (e.account === a.id) f -= e.amount;
      for (const sf of sinking) if (sf.saved > 5e-3 && sf.due > first && acctOf0(sf.account) === a.id) f -= sf.saved;
      const keeps = acctOf0(bufferAcct) === a.id || efAcct0 === a.id;
      if (acctOf0(bufferAcct) === a.id) f -= bufferHave;
      if (efAcct0 === a.id) f -= cushion - surplus0 - bufferHave;
      const was = a.id === spendAcct0 ? unspent : 0;
      f = keeps ? f : Math.min(f, was);
      if (Math.abs(f) > 5e-3) free[a.id] = round2(f);
    }
  }
  const skipped = new Set(Object.entries(data.checks || {}).filter(([, day]) => day?.["skip-extras"]?.skip).map(([day]) => day));
  const paydays = [];
  for (let i = 0; i < count && i + 1 < schedule.length; i++) {
    const { date: d, pay, checks, early: paidEarly, cameIn, wentBy } = schedule[i];
    const next = schedule[i + 1].date;
    const efStart = round2(cushion - bufferHave);
    const expectedOn = !paidEarly && !cameIn && checks[0].expectedOn > profile.asOf && checks[0].expectedOn < d ? checks[0].expectedOn : null;
    const on = d >= profile.asOf ? expectedOn || d : addDays(profile.asOf, 1);
    const debtOn = d > profile.asOf ? expectedOn || d : addDays(profile.asOf, 1);
    addInterestThrough(d);
    const items = [...wentBy ? paidSince : [], ...itemsBetween(addDays(d > profile.asOf ? d : profile.asOf, 1), next)];
    const rolled = i === 0 ? unspent : 0;
    let left = round2(pay + rolled);
    const surplus = round2(Math.max(0, cushion - cushionTarget));
    if (surplus) {
      cushion = round2(cushion - surplus);
      left += surplus;
    }
    const fromPay = items.filter((e) => !e.fromSetAside);
    const billsTotal = round2(fromPay.reduce((s, e) => s - e.amount, 0));
    left -= billsTotal;
    const days = daysBetween(d, next);
    const spending = round2((profile.weeklyEveryday || 0) * days / 7);
    left -= spending;
    const envelopes = [];
    for (const v of profile.envelopes || []) {
      for (let day = addDays(d, 1); day <= next; day = addDays(day, 1)) if (weekdayOf(day) === v.weekday) envelopes.push({ ...v, date: day });
    }
    left -= envelopes.reduce((x, v) => x + v.amount, 0);
    const setAsides = [];
    for (const sf of sinking) {
      if (items.some((e) => e.id === sf.id && e.fromSetAside)) {
        const gap = round2(Math.max(0, sf.amount - sf.saved));
        if (gap > 0) setAsides.push({ name: sf.name, amount: gap, due: sf.due, dueNow: true });
        left -= gap;
        sf.saved = 0;
        sf.due = nextOccurrence(sf, addDays(sf.due, 1));
        sf.amount = sf.full;
        delete sf.spent;
        continue;
      }
      if (sf.due <= d || daysBetween(d, sf.due) > SET_ASIDE_DAYS) continue;
      const cover = schedule.filter((p) => p.date < sf.due).pop()?.date ?? d;
      const paysLeft = Math.max(1, schedule.filter((p) => p.date >= d && p.date < cover).length);
      const put2 = round2(Math.max(0, Math.min((sf.amount - sf.saved) / paysLeft, left + Math.max(0, cushion - bufferHave - efFloor))));
      sf.saved = round2(sf.saved + put2);
      setAsides.push({ name: sf.name, amount: put2, due: sf.due, saved: sf.saved, total: sf.amount, account: sf.account });
      left -= put2;
    }
    const toBuffer = round2(Math.max(0, Math.min(left, buffer - bufferHave)));
    bufferHave = round2(bufferHave + toBuffer);
    cushion = round2(cushion + toBuffer);
    left = round2(left - toBuffer);
    const toFloor = Math.max(0, efFloor - (cushion - bufferHave));
    let ef = round2(Math.max(0, Math.min(left, cushionTarget - cushion, Math.max(toFloor, profile.emergencyFund.maxPerPayday ?? Infinity))));
    cushion = round2(cushion + ef);
    left = round2(left - ef);
    const extras = [];
    for (const x of doneExtras.filter((y) => y.payday === d)) {
      const amt = round2(Math.min(x.amount, Math.max(0, bal[x.to])));
      if (amt <= 5e-3) continue;
      const debt = debtById[x.to];
      bal[x.to] = round2(bal[x.to] - amt);
      paying(x.to, debtOn);
      left = round2(left - amt);
      const had = extras.find((e) => e.id === x.to);
      if (had) {
        had.amount = round2(had.amount + amt);
        had.done = round2(had.done + amt);
        had.paysOff = bal[x.to] <= 5e-3;
        continue;
      }
      extras.push({ id: debt.id, name: debt.name, apr: debt.apr, amount: amt, done: amt, paysOff: bal[x.to] <= 5e-3, account: debt.paidFrom });
    }
    const skip = skipped.has(d);
    const skippedToFund = skip ? round2(Math.max(0, Math.min(left, cushionTarget - cushion))) : 0;
    if (skippedToFund) {
      ef = round2(ef + skippedToFund);
      cushion = round2(cushion + skippedToFund);
      left = round2(left - skippedToFund);
    }
    for (const debt of avalanche) {
      if (left <= 5e-3) break;
      if (!(bal[debt.id] > 0)) continue;
      const amt = left >= bal[debt.id] ? round2(bal[debt.id]) : roundDown(left);
      if (amt <= 5e-3) break;
      bal[debt.id] = round2(bal[debt.id] - amt);
      paying(debt.id, debtOn);
      left = round2(left - amt);
      const had = extras.find((e) => e.id === debt.id);
      if (had) {
        had.amount = round2(had.amount + amt);
        had.paysOff = bal[debt.id] <= 5e-3;
      } else extras.push({ id: debt.id, name: debt.name, apr: debt.apr, amount: amt, paysOff: bal[debt.id] <= 5e-3, account: debtById[debt.id].paidFrom });
      debtEvents.push({ date: debtOn, delta: -amt, what: `${debt.name} extra`, id: debt.id });
    }
    const short = left < -5e-3 ? round2(-left) : 0;
    if (short) cushion = round2(cushion - short);
    const leftover = left > 5e-3 ? round2(left) : 0;
    if (leftover) cushion = round2(cushion + leftover);
    const efHave = round2(cushion - bufferHave);
    const belowFloor = short > 0 && efHave < efFloor - 5e-3;
    const wasBelow = efStart < efFloor - 5e-3;
    const payAcct = checks[0].account || "main";
    const acctOf = (a) => a || payAcct;
    const accounts = {};
    const add = (acct, label, amt) => {
      if (!(amt > 5e-3)) return;
      const a = accounts[acctOf(acct)] ||= { id: acctOf(acct), total: 0, parts: [] };
      a.total = round2(a.total + amt);
      const part = a.parts.find((x) => x[0] === label);
      if (part) part[1] = round2(part[1] + amt);
      else a.parts.push([label, round2(amt)]);
    };
    for (const e of fromPay) add(e.account, "bills", -e.amount);
    add(profile.everydayAccount, "spending money", spending);
    for (const v of envelopes) add(v.account, v.name.toLowerCase(), v.amount);
    for (const x of setAsides) add(x.account, "set-aside", x.amount);
    add(bufferAcct, "buffer", toBuffer);
    add(profile.emergencyFund.account, "emergency fund", ef);
    for (const x of extras) add(x.account, `${x.name} extra`, x.amount);
    const landed = {};
    const there = {};
    const put = (id, label, amt) => {
      if (Math.abs(amt) <= 5e-3) return;
      landed[id] = round2((landed[id] || 0) + amt);
      const part = (there[id] ||= []).find((x) => x[0] === label);
      if (part) part[1] = round2(part[1] + amt);
      else there[id].push([label, round2(amt)]);
    };
    for (const c of checks) if (acctOf(c.account) !== payAcct) put(acctOf(c.account), "paid in directly", c.amount);
    const landedPay = round2(checks.filter((c) => acctOf(c.account) !== payAcct).reduce((x, c) => x + c.amount, 0));
    const spendAcct = acctOf(profile.everydayAccount);
    let held = surplus + (spendAcct === payAcct ? rolled : 0);
    if (i === 0 && payAcct === payAcct0) {
      for (const [id, amt] of Object.entries(free)) put(id, amt > 0 ? "already in it" : "what it\u2019s short", amt);
      held = round2(rolled + surplus - Object.values(free).reduce((x, v) => x + v, 0));
    } else if (rolled > 5e-3 && spendAcct !== payAcct) {
      put(spendAcct, "paid in directly", rolled);
      held = surplus;
    }
    const efAcct = acctOf(profile.emergencyFund.account);
    if (short && efAcct !== payAcct) put(efAcct, "from the emergency fund in it", short);
    const transfers = [...new Set([...Object.keys(accounts), ...Object.keys(landed)])].filter((id) => id !== payAcct).flatMap((id) => {
      const a = accounts[id] || { id, total: 0, parts: [] };
      const need = round2(a.total - (landed[id] || 0));
      if (!(need > 5e-3)) return [];
      const total = roundUp(need);
      const extra = round2(total - need);
      const parts = [...a.parts, ...(there[id] || []).map(([k, v]) => [k, -v])];
      return [{ ...a, total, parts: extra > 5e-3 ? [...parts, ["rounded up", extra]] : parts }];
    });
    const moves = Object.entries(landed).map(([id, amt]) => {
      const total = round2(amt - (accounts[id]?.total || 0));
      const paid = (there[id] || []).find(([k]) => k === "paid in directly")?.[1] || 0;
      return { id, total: paid >= total - 5e-3 ? total : round2(Math.max(paid, roundDown(total))), parts: [...there[id] || [], ...accounts[id] ? [["needed there", -accounts[id].total]] : []] };
    }).filter((m) => m.total > 5e-3);
    const intoPay = round2(pay - landedPay + held + moves.reduce((x, m) => x + m.total, 0));
    const keepTotal = round2(intoPay - transfers.reduce((x, a) => x + a.total, 0));
    const rounding = round2(transfers.reduce((x, a) => x + (a.parts.find(([k]) => k === "rounded up")?.[1] || 0), 0));
    const shortHere = round2((accounts[payAcct]?.total || 0) - keepTotal);
    const freeHere = round2(held - (spendAcct === payAcct ? rolled : 0) - surplus);
    const keep = { id: payAcct, total: round2(keepTotal - freeHere), parts: [
      ...accounts[payAcct]?.parts || [],
      ...freeHere < -5e-3 ? [["what it\u2019s short", -freeHere]] : freeHere > 5e-3 ? [["already in it", -freeHere]] : [],
      ...shortHere > 5e-3 && shortHere <= rounding + 5e-3 ? [["transfer rounded up", -shortHere]] : []
    ] };
    paydays.push({
      date: d,
      next,
      days,
      pay,
      rolled,
      checks,
      paidEarly: !!paidEarly,
      items,
      billsTotal,
      spending,
      envelopes,
      setAsides,
      ef,
      toBuffer,
      surplus,
      leftover,
      extras,
      short,
      cushion,
      efStart,
      efHave,
      belowFloor,
      wasBelow,
      keep,
      transfers,
      moves,
      ...skip ? { skipped: true, skippedToFund } : {},
      ...cameIn ? { cameIn: true } : {},
      ...wentBy ? { wentBy: true } : {},
      ...checks.some((c) => c.late) ? { late: true } : {},
      ...on !== d ? { on } : {},
      ...expectedOn ? { expectedOn } : {},
      ...i === 0 && weekStarted ? { weekStarted: true, spentAhead } : {}
    });
  }
  const paidOff = Object.fromEntries(data.debts.filter((x) => x.balance > 0 && bal[x.id] <= 5e-3 && lastPaid[x.id]).map((x) => [x.id, lastPaid[x.id]]));
  return { before, paydays, efTarget, efFloor, buffer, debtEvents, paidOff, interest, charged };
}
function reminders(data, today, opts = {}) {
  const { profile } = data;
  const debts = data.debts.filter((d) => !d._limited);
  const n = profile.notify;
  const on = (topic) => !opts.topics || opts.topics[topic] !== false;
  const occasionIds = new Set(data.bills.filter((b) => b.occasion).map((b) => b.id));
  const wants = (e) => opts.items?.[e.id] ?? on(e.autopay ? "autopay" : "manual");
  const due = n.daysAhead < 0 ? [] : cashEvents(data, today, addDays(today, Math.max(1, n.daysAhead))).filter((e) => (e.kind === "bill" || e.kind === "debt") && (e.late || e.date >= today && e.date <= addDays(today, n.daysAhead)) && !occasionIds.has(e.id) && wants(e)).filter((e) => !opts.once || (e.late ? addDays(e.late, 1) === today : e.date === addDays(today, n.daysAhead)));
  const warnings = [];
  const ahead = cashOutlook(data, today, addDays(today, n.cashLookaheadDays)).filter((e) => e.date >= today);
  const firstShort = ahead.find((e) => e.short);
  if (firstShort && on("cash")) {
    const low = Math.min(...ahead.map((e) => e.balance));
    warnings.push(`Cash runs short ${dayLabel(firstShort.date)}; lowest ${money(low)}.`);
  }
  const updates = [];
  for (const a of on("updates") ? profile.accounts.filter((x) => !x._limited) : []) {
    const age = daysBetween(a.asOf, today);
    if (age >= n.staleTransactionsDays) updates.push(`${a.name}: balance last updated ${dayLabel(a.asOf)} (${age} days ago). Update it or link the account.`);
  }
  for (const d of on("updates") ? debts : []) {
    if (!(d.balance > 0)) continue;
    const age = daysBetween(d.workedOutTo || d.balanceAsOf, today);
    if (age >= n.staleBalanceDays) updates.push(`${d.name}: balance is ${age} days old. Update it or link the account.`);
  }
  const weekly = weekdayOf(today) === n.weeklyDigestDay && on("weekly");
  if (weekly) {
    const est = debts.filter((d) => d.balance > 0 && d.aprSource === "estimate").map((d) => d.name);
    if (est.length) updates.push(`APR is still an estimate for: ${est.join(", ")}.`);
    const unknownMin = debts.filter((d) => d.balance > 0 && d.minimum == null).map((d) => d.name);
    if (unknownMin.length) updates.push(`Minimum payment unknown for: ${unknownMin.join(", ")}.`);
    const info = data.bills.filter((b) => b.needsInfo).map((b) => b.name);
    if (info.length) updates.push(`Charges to identify: ${info.join(", ")}.`);
    for (const item of profile.openItems.filter((i) => !i.done)) updates.push(`Open item: ${item.text}`);
  }
  for (const d of debts.filter((x) => x.balance > 0 && x.promos && on("big"))) {
    for (const pr of d.promos) {
      const days = daysBetween(today, pr.deadline);
      if ([60, 30, 14, 7, 1].includes(days)) warnings.push(`${d.name}: pay off the ${money(pr.amount)} promo by ${dayLabel(pr.deadline)}, ${pr.deadline.slice(0, 4)} or ${money(pr.deferredInterest)}+ of back interest is charged.`);
    }
  }
  for (const b of data.bills.filter((x) => (x.everyMonths || 1) > 1 && x.nextDue && !x.occasion && !fromFund(x) && x.amount >= 100 && on("big"))) {
    const days = daysBetween(today, nextOccurrence(b, today));
    if ([30, 14, 7].includes(days)) warnings.push(`${b.name} (${money(b.amount)}) is due ${dayLabel(nextOccurrence(b, today))}. Make sure the set-aside is in the account it's paid from.`);
  }
  const occasions = [];
  for (const b of data.bills.filter((x) => x.occasion && opts.occasions?.[x.id])) {
    const date = nextOccurrence(b, today);
    const days = daysBetween(today, date);
    if (days === 14 || days === 7) occasions.push(`${b.name} is ${days === 14 ? "in 2 weeks" : "in 1 week"} (${dayLabel(date)}). ${money(b.amount)} is set aside for it.`);
  }
  return { today, due, warnings, updates, weekly, occasions };
}
const dueWhen = (e, today) => e.late ? e.late === today ? "Due today" : `Was due ${dayLabel(e.late)}` : dayLabel(e.date);
const lateNote = (e) => e.late ? e.autopay ? ", hasn\u2019t come out yet" : ", not paid yet" : "";
function reminderText(r) {
  const lines = [];
  if (r.due.length) {
    lines.push("DUE SOON");
    for (const e of r.due) lines.push(`- ${dueWhen(e, r.today)}: ${e.name} ${money(-e.amount)}${e.autopay ? " (autopay)" : ""}${e.estimated ? " (estimate)" : ""}${lateNote(e)}`);
    lines.push("");
  }
  if (r.warnings.length) {
    lines.push("HEADS UP");
    for (const w of r.warnings) lines.push(`- ${w}`);
    lines.push("");
  }
  if (r.updates.length) {
    lines.push("NEEDS UPDATING");
    for (const u of r.updates) lines.push(`- ${u}`);
  }
  return lines.join("\n").trim();
}
function reminderPush(r) {
  const lines = r.due.slice(0, 3).map((e) => `${dueWhen(e, r.today)}: ${e.name} ${money(-e.amount)}${e.autopay ? " (autopay)" : ""}${lateNote(e)}`);
  if (r.due.length > 3) lines.push(`+${r.due.length - 3} more due`);
  if (r.warnings.length) lines.push(r.warnings[0]);
  if (r.updates.length) lines.push(`${r.updates.length} thing${r.updates.length === 1 ? "" : "s"} to update`);
  for (const o of r.occasions || []) lines.push(o);
  if (!lines.length) return null;
  const title = r.due.length ? `${r.due.length} payment${r.due.length === 1 ? "" : "s"} due soon` : !r.warnings.length && !r.updates.length && r.occasions?.length ? "Coming up" : r.warnings.length ? "Budget heads-up" : "Budget: time to update";
  return { title, body: lines.join("\n"), url: r.due.length || r.warnings.length ? "/#overview" : "/#todo", tag: "daily" };
}
function statementClosed(d, due) {
  if (d.statementDay == null) return null;
  return [0, -1, -2].map((k) => dueDateIn(addMonths(due.slice(0, 7), k), d.statementDay)).find((x) => x <= addDays(due, -14));
}
function toUpdate(data, today) {
  const { profile } = data;
  const beforePayday = (due, first) => {
    const payday = payDays(profile, addDays(due, -31), 12).map((p) => p.date).filter((d) => d < due).pop();
    const last = payday && addDays(payday, -1);
    return last && last > first ? [first, last] : [first];
  };
  const out = [];
  const next = new Map();
  for (const e of cashEvents(data, addDays(today, 1), addDays(today, 10))) {
    if (e.kind === "bill" && !e.late && !next.has(e.id)) next.set(e.id, e);
  }
  for (const b of data.bills) {
    const e = next.get(b.id);
    if (!e?.estimated || b.occasion || b._limited) continue;
    out.push({ kind: "bill", id: b.id, name: b.name, due: e.date, amount: round2(-e.amount), ...b.utility ? { utility: b.utility } : {}, remind: beforePayday(e.date, addDays(e.date, -10)) });
  }
  for (const d of data.debts) {
    if (d.link || d._limited || !(d.balance > 0) || d.dueDay == null || !["card", "heloc"].includes(d.type)) continue;
    let due = dueDateIn(today.slice(0, 7), d.dueDay);
    if (due <= today) due = dueDateIn(addMonths(today.slice(0, 7), 1), d.dueDay);
    const closed = statementClosed(d, due) || addDays(due, -24);
    const first = addDays(closed, 2);
    if (today < first || !(d.balanceAsOf < closed)) continue;
    out.push({ kind: "debt", id: d.id, name: d.name, due, balanceAsOf: d.balanceAsOf, remind: beforePayday(due, first) });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}
function updateReminder(items, sent, today) {
  const day = (d) => parseDate(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const keep = {};
  const now = [];
  for (const x of items) {
    const key = `${x.kind}:${x.id}:${x.due}`;
    const due = x.remind.filter((d) => d <= today).length;
    keep[key] = Math.max(sent[key] || 0, due);
    if (due > (sent[key] || 0)) now.push(x);
  }
  if (!now.length) return { message: null, sent: keep };
  const lines = now.map((x) => x.kind === "bill" ? `${x.name}, due ${day(x.due)}: planned at about ${money(x.amount)}. Enter the real bill.` : `${x.name}, due ${day(x.due)}: the new statement should be out. Update the balance and minimum.`);
  return {
    message: {
      title: now.length === 1 ? "Update before it\u2019s due" : `${now.length} to update before they\u2019re due`,
      body: [...lines.slice(0, 4), ...lines.length > 4 ? [`+${lines.length - 4} more`] : []].join("\n"),
      url: "/#todo",
      tag: "prep"
    },
    sent: keep
  };
}
const NOTIFY_KINDS = {
  summary: "Daily summary",
  due: "Bills due soon only",
  update: "Reminder to update balances"
};
const NOTIFY_TOPICS = {
  manual: { label: "Bills I pay myself", on: true },
  autopay: { label: "Bills on autopay", on: false },
  cash: { label: "Cash running short", on: true },
  big: { label: "Big bills and promo deadlines", on: true },
  updates: { label: "Balances that need updating", on: false },
  weekly: { label: "Monday list of open items", on: false },
  // (Sent in the morning when it's time, not at the times above: see updateReminder.)
  prep: { label: "Bills and card statements to update before they\u2019re due", on: true }
};
const defaultTopics = () => Object.fromEntries(Object.entries(NOTIFY_TOPICS).map(([k, v]) => [k, v.on]));
const DEFAULT_SCHEDULE = {
  times: [{ at: "08:00", kind: "summary" }, { at: "19:00", kind: "update" }],
  daysAhead: 3,
  occasions: {},
  topics: defaultTopics(),
  items: {}
};
function cleanSchedule(s) {
  const times = Array.isArray(s?.times) ? s.times : [];
  if (times.length > 6) throw new Error("At most 6 notification times.");
  const seen = new Set();
  const out = [];
  for (const t of times) {
    if (!/^([01]\d|2[0-3]):(00|15|30|45)$/.test(t?.at || "")) throw new Error("Times must be on the hour or quarter hour.");
    if (!NOTIFY_KINDS[t.kind]) throw new Error("Unknown notification type.");
    if (seen.has(t.at)) throw new Error(`${t.at} is listed twice.`);
    seen.add(t.at);
    out.push({ at: t.at, kind: t.kind });
  }
  out.sort((a, b) => a.at.localeCompare(b.at));
  const daysAhead = Number(s?.daysAhead);
  if (!Number.isInteger(daysAhead) || daysAhead < -1 || daysAhead > 14) throw new Error("Days ahead must be off or 0 to 14.");
  const occasions = {};
  for (const [id, on] of Object.entries(s?.occasions || {})) {
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error("Bad occasion.");
    if (on === true) occasions[id] = true;
  }
  const topics = defaultTopics();
  for (const k of Object.keys(topics)) if (typeof s?.topics?.[k] === "boolean") topics[k] = s.topics[k];
  const items = {};
  for (const [id, v] of Object.entries(s?.items || {})) {
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error("Bad bill.");
    if (typeof v === "boolean") items[id] = v;
  }
  return { times: out, daysAhead, occasions, topics, items };
}
function scheduledPush(data, today, kind, daysAhead, occasions = {}, topics = {}, items = {}) {
  const withDays = { ...data, profile: { ...data.profile, notify: { ...data.profile.notify, daysAhead } } };
  const r = reminders(withDays, today, { occasions, topics: { ...defaultTopics(), ...topics }, items, once: true });
  if (kind === "summary") {
    const sw = spendingWeek(data, today);
    const status = sw.left >= 0 ? `Spending money: ${money(sw.left)} left, about ${money(Math.floor(sw.left / sw.daysLeft))}/day for ${sw.daysLeft} day${sw.daysLeft === 1 ? "" : "s"}.` : `Spending money: ${money(-sw.left)} over this week.`;
    const msg = reminderPush(r);
    if (!msg) return { title: "Budget", body: `${status}
Nothing due that needs you.`, url: "/#overview", tag: "daily" };
    return { ...msg, body: `${msg.body}
${status}` };
  }
  if (kind === "due") {
    if (!r.due.length && !r.occasions.length) return null;
    return reminderPush({ ...r, warnings: [], updates: [] });
  }
  if (kind === "update") {
    const stale = data.profile.accounts.filter((a) => !a.link && !a._limited && a.asOf < today);
    if (!stale.length) return null;
    return { title: "Update your balances", body: `${stale.map((a) => a.name).join(", ")} ${stale.length === 1 ? "isn\u2019t" : "aren\u2019t"} linked to a bank. Open the app and update ${stale.length === 1 ? "its balance" : "their balances"}.`, url: "/#accounts", tag: "update" };
  }
  return null;
}
function debtMoves(history, debts, today, from, to) {
  const kept = history.filter((h) => h.parts);
  const end = to >= today ? Object.fromEntries(debts.map((d) => [d.id, d.balance])) : kept.filter((h) => h.date <= to).pop()?.parts;
  const start = kept.filter((h) => h.date <= from).pop() || kept.find((h) => h.date > from && h.date < to);
  if (!end || !start) return { moves: [] };
  const names = new Map(debts.map((d) => [d.id, d.name]));
  const moves = [...new Set([...Object.keys(start.parts), ...Object.keys(end)])].filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id), change: round2((end[id] || 0) - (start.parts[id] || 0)) })).filter((m) => Math.abs(m.change) >= 0.01).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  return { moves, ...start.date > from ? { since: start.date } : {} };
}
function planAhead(data, today) {
  const owed = data.debts.filter((d) => d.balance > 0);
  let plan;
  for (const weeks of [80, 160, 320]) {
    plan = paydayPlan(data, today, weeks);
    if (owed.every((d) => plan.paidOff[d.id])) break;
  }
  const debtFree = !owed.length ? today : owed.every((d) => plan.paidOff[d.id]) ? owed.map((d) => plan.paidOff[d.id]).sort().pop() : null;
  return { ...plan, debtFree, totalInterest: round2(Object.values(plan.interest).reduce((t, x) => t + x, 0)) };
}
function monthByMonth(data, ahead, today) {
  const owed = payoffOrder(data.debts);
  const bal = Object.fromEntries(owed.map((d) => [d.id, d.balance]));
  const moves = [...ahead.debtEvents, ...ahead.charged].filter((e) => e.id in bal).sort((a, b) => a.date.localeCompare(b.date));
  const last = [ahead.debtFree, ...Object.values(ahead.paidOff)].filter(Boolean).sort().pop() || today;
  let ef = Math.max(0, round2((ahead.before?.cashAfter ?? 0) - (ahead.buffer || 0)));
  const out = [];
  for (let m = today.slice(0, 7), i = 0, j = 0; m <= last.slice(0, 7); m = addMonths(m, 1)) {
    const end = `${m}-31`;
    for (; i < moves.length && moves[i].date <= end; i++) bal[moves[i].id] = round2(bal[moves[i].id] + moves[i].delta);
    for (; j < ahead.paydays.length && ahead.paydays[j].date <= end; j++) ef = ahead.paydays[j].efHave;
    const balances = Object.fromEntries(owed.map((d) => [d.id, Math.max(0, bal[d.id])]));
    const paid = Object.fromEntries(owed.filter((d) => ahead.paidOff[d.id]?.slice(0, 7) === m).map((d) => [d.id, true]));
    out.push({ month: m, balances, paid, total: round2(Object.values(balances).reduce((t, x) => t + x, 0)), ef: round2(Math.max(0, ef)) });
  }
  return out;
}
function debtPlanDaily(data, today, ahead = planAhead(data, today)) {
  const start = totals(data.debts).all;
  const events = ahead.debtEvents;
  const byDay = new Map();
  for (const e of events) byDay.set(e.date, round2((byDay.get(e.date) || 0) + e.delta));
  const last = [...byDay.keys()].sort().pop() || today;
  const out = [];
  let y = start;
  for (let d = today; d <= last; d = addDays(d, 1)) {
    if (d > today && byDay.has(d)) y = round2(y + byDay.get(d));
    out.push({ date: d, y: Math.max(0, y) });
  }
  return out;
}
function cashPlanDaily(data, today, to) {
  const ev = cashEvents(data, data.profile.asOf, to);
  const weeks = Math.ceil(daysBetween(data.profile.asOf, to) / 7) + 1;
  const extraOn = new Map();
  const outOn = (d, x) => {
    if (x) extraOn.set(d, round2((extraOn.get(d) || 0) + x));
  };
  for (const p of paydayPlan(data, today, weeks).paydays) {
    const on = p.on || p.date;
    outOn(on, p.extras.reduce((s, e) => s + e.amount - (e.done || 0), 0));
    if (!p.weekStarted) outOn(on, p.spending);
    for (const v of p.envelopes) if (v.date > data.profile.asOf) outOn(v.date, v.amount);
  }
  outOn(addDays(today, 1), Math.max(0, spendingWeek(data, today).left));
  let bal = cashInBank(data.profile);
  let extras = 0;
  const out = [];
  for (let d = data.profile.asOf, i = 0; d <= to; d = addDays(d, 1)) {
    while (i < ev.length && ev[i].date === d) bal = ev[i++].balance;
    extras = round2(extras + (extraOn.get(d) || 0));
    if (d >= today) out.push({ date: d, y: round2(bal - extras) });
  }
  return out;
}
function cashOutlook(data, today, to) {
  const { profile } = data;
  const plan = paydayPlan(data, today, Math.ceil(daysBetween(profile.asOf, to) / 7) + 2);
  const events = cashEvents(data, profile.asOf, to).map(({ balance, short, ...e }) => e);
  const spendAcct = profile.everydayAccount || incomesOf(profile)[0]?.account || "main";
  const add = (date, kind, name, amount, account, more = {}) => {
    if (date <= to && amount > 5e-3) events.push({ date, kind, name, amount: -round2(amount), account, ...more });
  };
  const p0 = plan.paydays[0];
  const leftNow = plan.before.spendLeft + (p0?.weekStarted ? Math.max(0, p0.spending - p0.spentAhead) : 0);
  add(today > profile.asOf ? today : profile.asOf, "spending", "Spending money left this week", leftNow, spendAcct);
  for (const p of plan.paydays) {
    const on = p.on || p.date;
    if (!p.weekStarted) add(on, "spending", p.days === 7 ? "Spending money for the week" : `Spending money until ${dayLabel(p.next)}`, p.spending, spendAcct);
    for (const v of p.envelopes) if (v.date > profile.asOf) add(v.date, "spending", v.name, v.amount, v.account || spendAcct);
    for (const x of p.extras) add(on, "extra", `Extra to ${x.name}`, x.amount - (x.done || 0), x.account || p.keep.id, { id: x.id });
  }
  const order = { pay: 0, debt: 1, bill: 1, spending: 2, extra: 3 };
  events.sort((a, b) => a.date.localeCompare(b.date) || !!b.late - !!a.late || order[a.kind] - order[b.kind]);
  let bal = cashInBank(profile);
  for (const e of events) {
    bal = round2(bal + e.amount);
    e.balance = bal;
    e.short = bal < 0;
  }
  return events;
}
const merchantKey = (s) => String(s || "").toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean).slice(0, 2).join(" ");
const people = (data) => data.household?.members || [];
const isSeparate = (data) => data.profile.money === "separate" && people(data).length > 1;
function shareOf(data, id) {
  const n = people(data).length;
  if (n < 2) return 1;
  if (data.profile.split === "income") {
    const all = monthlyIncome(data.profile);
    if (all > 0) return monthlyIncome({ incomes: incomesOf(data.profile).filter((i) => i._owner === id) }) / all;
  }
  return 1 / n;
}
function personData(data, id) {
  const s = shareOf(data, id);
  const own = (r) => r._owner === id;
  const joint = (r) => !r._owner || r._owner === "joint";
  const part = (n) => n == null ? n : round2(n * s);
  const accounts = [...data.profile.accounts.filter(own), ...data.profile.accounts.filter(joint).map((a) => ({ ...a, balance: part(a.balance), _share: s }))];
  const debts = [...data.debts.filter(own), ...data.debts.filter(joint).map((d) => ({
    ...d,
    balance: part(d.balance),
    payment: part(d.payment),
    minimum: part(d.minimum),
    limit: part(d.limit),
    start: d.start && { ...d.start, balance: part(d.start.balance) },
    _share: s
  }))];
  const bills = [...data.bills.filter(own), ...data.bills.filter(joint).map((b) => ({ ...b, amount: part(b.amount), _share: s, ...b.spentToward ? { spentToward: part(b.spentToward) } : {} }))];
  const jointIds = new Set([...data.profile.accounts, ...data.debts].filter(joint).map((x) => x.id));
  const mine = new Set([...accounts, ...debts].map((x) => x.id));
  const scaled = (t) => jointIds.has(t.account) ? { ...t, amount: part(t.amount) } : t;
  const budgetOf = people(data).find((m) => m.id === id)?.budget || {};
  const ef = data.profile.emergencyFund || {};
  return {
    ...data,
    person: id,
    share: s,
    profile: {
      ...data.profile,
      accounts,
      incomes: incomesOf(data.profile).filter(own),
      weeklyEveryday: budgetOf.weeklyEveryday ?? part(data.profile.weeklyEveryday || 0),
      everydayAccount: budgetOf.everydayAccount || data.profile.everydayAccount,
      emergencyFund: {
        ...ef,
        target: part(ef.target || 0),
        floor: part(ef.floor),
        maxPerPayday: part(ef.maxPerPayday),
        buffer: ef.buffer && { ...ef.buffer, amount: part(ef.buffer.amount || 0) }
      },
      envelopes: (data.profile.envelopes || []).map((v) => ({ ...v, amount: part(v.amount) })),
      asOf: accounts.reduce((m, a) => a.asOf && a.asOf < m ? a.asOf : m, data.today)
    },
    debts,
    bills,
    subscriptions: data.subscriptions.filter(own),
    transactions: data.transactions.filter((t) => mine.has(t.account)).map(scaled),
    cardTx: data.cardTx.filter((t) => mine.has(t.target)).map(scaled)
  };
}
const planFor = (data, id) => isSeparate(data) && id ? personData(data, id) : data;
function compareMoney(data, today = data.today || data.profile.asOf, as = (d) => d) {
  const run = (d) => {
    const a = planAhead(as(d), today);
    return { debtFree: a.debtFree, interest: a.totalInterest, noDebt: !d.debts.some((x) => x.balance > 0) };
  };
  const pooled = run(data);
  const each = people(data).map((m) => ({ id: m.id, name: m.name, ...run(personData(data, m.id)) }));
  return {
    pooled: { debtFree: pooled.debtFree, interest: pooled.interest },
    separate: {
      debtFree: each.some((x) => !x.debtFree) ? null : each.map((x) => x.debtFree).sort().pop() || null,
      interest: round2(each.reduce((t, x) => t + x.interest, 0)),
      people: each.map(({ id, name, debtFree, interest, noDebt }) => ({ id, name, debtFree, interest, noDebt }))
    }
  };
}
const GENERIC = new Set([
  "bill",
  "bills",
  "payment",
  "payments",
  "autopay",
  "monthly",
  "standby",
  "subscription",
  "subscriptions",
  "card",
  "credit",
  "loan",
  "account",
  "electric",
  "water",
  "trash",
  "sewer",
  "services",
  "service",
  "premium",
  "insurance",
  "internet",
  "phone",
  "home",
  "equity",
  "line",
  "first",
  "bank"
]);
const payeeWords = (rec) => [...new Set(`${rec.name || ""} ${rec.lender || ""}`.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && !GENERIC.has(w)))];
const mentions = (t, words) => {
  const d = String(t.description || "").toLowerCase().replace(/[^a-z]/g, "");
  return words.some((w) => d.includes(w));
};
const STATES = {
  al: "alabama",
  ak: "alaska",
  az: "arizona",
  ar: "arkansas",
  ca: "california",
  co: "colorado",
  ct: "connecticut",
  de: "delaware",
  fl: "florida",
  ga: "georgia",
  hi: "hawaii",
  id: "idaho",
  il: "illinois",
  in: "indiana",
  ia: "iowa",
  ks: "kansas",
  ky: "kentucky",
  la: "louisiana",
  me: "maine",
  md: "maryland",
  ma: "massachusetts",
  mi: "michigan",
  mn: "minnesota",
  ms: "mississippi",
  mo: "missouri",
  mt: "montana",
  ne: "nebraska",
  nv: "nevada",
  nh: "newhampshire",
  nj: "newjersey",
  nm: "newmexico",
  ny: "newyork",
  nc: "northcarolina",
  nd: "northdakota",
  oh: "ohio",
  ok: "oklahoma",
  or: "oregon",
  pa: "pennsylvania",
  ri: "rhodeisland",
  sc: "southcarolina",
  sd: "southdakota",
  tn: "tennessee",
  tx: "texas",
  ut: "utah",
  vt: "vermont",
  va: "virginia",
  wa: "washington",
  wv: "westvirginia",
  wi: "wisconsin",
  wy: "wyoming"
};
const fullName = (rec) => String(rec.name || "").toLowerCase().replace(/\(.*?\)/g, " ").split(/[^a-z]+/).filter(Boolean).map((w, i) => i === 0 && STATES[w] || w).join("");
const cutShort = (t, full) => {
  const d = String(t.description || "").toLowerCase().split(/[^a-z]+/).filter((w) => w && !BANK_WORDS.has(w)).join("");
  return d.length >= 8 && full.length > d.length && full.startsWith(d);
};
const namesIt = (t, words) => String(t.description || "").toLowerCase().split(/[^a-z]+/).some((x) => words.some((w) => x === w || x.length === w.length + 1 && x.startsWith(w) && x.endsWith("s")));
const LATE_DAYS = 5;
const PAYMENT_CATS = ["Debt payment", "Transfer"];
const PAYMENT_WORDS = /\b(payment|pmt|autopay|auto pay|epay)\b/i;
function withActualBills(data) {
  const asOf = data.profile.asOf;
  const out = (data.transactions || []).filter((t) => t.amount < 0 && t.date <= asOf);
  const used = new Set();
  const paidFor = new Map();
  const firstMonth = addMonths(asOf.slice(0, 7), -4);
  const lastMonth = addMonths(asOf.slice(0, 7), 2);
  const utilities = { ...data.utilities || {} };
  const watched = new Set((data.profile.accounts || []).filter((a) => a.live && !a._limited).map((a) => a.id));
  const lateFrom = addDays(asOf, -LATE_DAYS);
  let ownMoves = null;
  const everyday = new Set(data.profile.everydayCategories || []);
  const matchBill = (b) => {
    const words = payeeWords(b);
    if (!words.length || b.occasion || fromFund(b)) return b;
    const full = fullName(b);
    const named = (x) => mentions(x, words) || cutShort(x, full);
    const namedStrict = (x) => namesIt(x, words) || cutShort(x, full);
    const fixed = !b.utility && !b.estimated;
    const paidOn = {};
    const found = [];
    const missing = [];
    let price = b.amount;
    let farOff = null;
    for (const { date: D } of billDueDates(b, firstMonth, lastMonth)) {
      if (addDays(D, -12) > asOf) break;
      const around = (x) => !used.has(x) && (!b.paidFrom || x.account === b.paidFrom) && !["Income", ...PAYMENT_CATS].includes(x.category) && named(x) && x.date >= addDays(D, -12) && x.date <= addDays(D, 5);
      const expect = b.billFor === D && b.billAmount > 0 ? b.billAmount : price;
      let t = out.find((x) => around(x) && (!fixed || Math.abs(-x.amount - expect) <= Math.max(5, expect * 0.25)));
      if (!t && fixed) {
        const only = out.filter((x) => around(x) && namedStrict(x) && !everyday.has(x.category));
        if (only.length === 1) {
          const a = -only[0].amount;
          if (a >= price * 0.6 && a <= price * 1.8 || farOff != null && Math.abs(a - farOff) <= Math.max(2, a * 0.15)) [t] = only;
          else farOff = a;
        }
      }
      if (t) {
        farOff = null;
        price = -t.amount;
      }
      if (!t) {
        if (D <= asOf && D >= lateFrom && !out.some((x) => (!b.paidFrom || x.account === b.paidFrom) && x.category !== "Income" && named(x) && x.date >= addDays(D, -12) && x.date <= addDays(D, 5))) missing.push(D);
        continue;
      }
      used.add(t);
      paidFor.set(t, { forBill: b.id, ...everyday.has(t.category) ? { category: b.category || "Utilities", filedAs: t.category } : {} });
      found.push({ D, t });
      if (D > asOf) paidOn[D] = { date: t.date, amount: -t.amount };
    }
    let movedTo = null;
    if (fixed && (b.everyMonths || 1) === 1 && !b.found) {
      const since = found.length ? found[found.length - 1].t.date : addDays(asOf, -35);
      const moved = out.filter((x) => !used.has(x) && x.date > since && (!b.paidFrom || x.account === b.paidFrom) && !["Income", ...PAYMENT_CATS].includes(x.category) && !everyday.has(x.category) && namedStrict(x) && -x.amount >= price * 0.6 && -x.amount <= price * 1.8).sort((x, y) => x.date.localeCompare(y.date));
      for (const x of moved) {
        used.add(x);
        paidFor.set(x, { forBill: b.id });
        found.push({ D: x.date, t: x });
      }
      if (moved.length) {
        movedTo = Number(moved[moved.length - 1].date.slice(8));
        missing.length = 0;
        for (const k of Object.keys(paidOn)) delete paidOn[k];
      }
    }
    if (!found.length) return b;
    const last = found[found.length - 1].t;
    const u = b.utility && utilities[b.utility];
    if (u) {
      const months = { ...u.months };
      for (const { D, t } of found) {
        const um = addMonths(D.slice(0, 7), -(u.payMonthOffset || 0));
        const was = months[um];
        months[um] = { ...was || {}, amount: -t.amount, actual: true, ...was && !was.actual && was.amount > 0 ? { estimate: was.amount } : {} };
      }
      utilities[b.utility] = { ...u, months };
    }
    const late = watched.has(b.paidFrom) ? missing.map((date) => ({ date })) : [];
    const recent = found.slice(-3).map((f) => -f.t.amount);
    const differ = (x, y) => Math.abs(x - y) > Math.max(0.5, Math.max(x, y) * 0.01);
    const varies = recent.length === 3 && differ(recent[0], recent[1]) && differ(recent[1], recent[2]) && differ(recent[0], recent[2]);
    const planned = varies ? { amount: round2((recent[0] + recent[1] + recent[2]) / 3), averaged: 3 } : { amount: -last.amount };
    return {
      ...b,
      ...u ? {} : { ...planned, entered: b.amount },
      lastPaid: { date: last.date, amount: -last.amount },
      paidOn,
      ...late.length ? { late } : {},
      ...movedTo ? { dueDays: [movedTo], movedFrom: b.dueDays } : {}
    };
  };
  const matched = data.bills.map(matchBill);
  for (const [k, u] of Object.entries(utilities)) utilities[k] = utilityLevel(u);
  const occasions = data.bills.filter((b) => b.occasion && b.nextDue && b.amount > 0);
  const toward = {};
  for (const t of occasions.length ? data.transactions || [] : []) {
    if (t.category !== "Occasions" || t.date > asOf || t.date < addDays(asOf, -60)) continue;
    let best = null;
    for (const b of occasions) {
      const d = nextOccurrence(b, t.date);
      if (d <= addDays(t.date, 60) && (!best || d < best.d)) best = { key: `${b.id}|${d}`, d };
    }
    if (best) toward[best.key] = round2((toward[best.key] || 0) - t.amount);
  }
  const bills = matched.map((b) => {
    const level = b.utility && utilities[b.utility]?.level;
    if (b.occasion && b.nextDue) {
      const due = nextOccurrence(b, addDays(asOf, 1));
      const spent = toward[`${b.id}|${due}`] || 0;
      return spent > 5e-3 ? { ...b, billAmount: round2(Math.max(0, b.amount - spent)), billFor: due, spentToward: spent } : b;
    }
    return level && level !== 1 ? { ...b, amount: round2(b.amount * level), entered: b.entered ?? b.amount } : b;
  });
  const debts = data.debts.map((d) => {
    const words = payeeWords(d);
    const full = fullName(d);
    const dueAround = (date) => d.dueDay == null ? [] : [-1, 0, 1].map((k) => dueDateIn(addMonths(date.slice(0, 7), k), d.dueDay));
    const near = (date, before, after) => dueAround(date).some((D) => date >= addDays(D, -before) && date <= addDays(D, after));
    const amounts = [d.payment, d.minimum].filter((x) => x > 0);
    const isPaymentAmount = (x) => amounts.some((a) => Math.abs(-x.amount - a) <= Math.max(1, a * 0.02));
    const named = words.length ? out.filter((x) => !used.has(x) && (!d.paidFrom || x.account === d.paidFrom) && (mentions(x, words) || cutShort(x, full)) && (PAYMENT_CATS.includes(x.category) || x.category !== "Income" && !x.edited && (PAYMENT_WORDS.test(x.description || "") || isPaymentAmount(x) && near(x.date, 5, 5)))) : [];
    const onCard = (data.cardTx || []).filter((t) => t.target === d.id && t.amount > 0);
    const recorded = onCard.length ? out.filter((x) => !used.has(x) && !named.includes(x) && x.category !== "Income" && !(ownMoves ||= ownPairs(data)).has(x) && onCard.some((t) => Math.abs(-x.amount - t.amount) < 5e-3 && x.date >= addDays(t.date, -3) && x.date <= addDays(t.date, 7))) : [];
    const mine = [...named, ...recorded];
    for (const x of mine) {
      used.add(x);
      paidFor.set(x, { forDebt: d.id, ...x.category === "Debt payment" || x.category === "Transfer" && (ownMoves ||= ownPairs(data)).has(x) ? {} : { category: "Debt payment", filedAs: x.category } });
    }
    const pays = mine.map((x) => ({ date: x.date, amount: -x.amount }));
    const seenOut = [...mine, ...words.length ? out.filter((x) => !used.has(x) && (!d.paidFrom || x.account === d.paidFrom) && x.category !== "Income" && (mentions(x, words) || cutShort(x, full))) : []].map((x) => ({ date: x.date, amount: -x.amount }));
    if (d.lastPayment?.date && d.lastPayment.date <= asOf && d.lastPayment.amount > 0 && !pays.some((p) => p.date === d.lastPayment.date)) {
      pays.push({ date: d.lastPayment.date, amount: d.lastPayment.amount });
    }
    if (!pays.length) return d;
    pays.sort((a, b) => a.date.localeCompare(b.date));
    const next = { ...d, lastPaid: pays[pays.length - 1] };
    const inBalance = (p) => d.autopay && dueAround(p.date).some((D) => D <= d.balanceAsOf && p.date >= D && p.date <= addDays(D, LATE_DAYS));
    if (!d.link && d.balanceAsOf) {
      const since = pays.filter((p) => p.date > d.balanceAsOf && !inBalance(p));
      const daily = d.type === "loan" && d.apr > 0 && ["actual", "derived"].includes(d.aprSource) ? d.apr / 365 : 0;
      let bal = d.balance, interest = 0;
      if (daily && since.length) {
        let from = [
          ...pays.filter((p) => (p.date <= d.balanceAsOf || inBalance(p)) && p.date >= addDays(d.balanceAsOf, -31)).map((p) => p.date),
          ...d.autopay ? dueAround(d.balanceAsOf).filter((D) => D <= d.balanceAsOf) : []
        ].sort().pop() || d.balanceAsOf;
        for (const p of since) {
          const int = round2(bal * daily * Math.max(0, daysBetween(from, p.date)));
          interest += int;
          bal = round2(bal + int - p.amount);
          from = p.date;
        }
      } else bal -= since.reduce((s, p) => s + p.amount, 0);
      if (since.length) {
        Object.assign(next, { paidSince: since, balanceRead: d.balance, balance: round2(Math.max(0, bal)) });
        if (daily) Object.assign(next, { interestSince: round2(interest), workedOutTo: since[since.length - 1].date });
      }
    }
    if (d.dueDay != null) {
      if (d.dueDayEstimated && d.autopay && pays.some((p) => near(p.date, 2, 2))) next.dueDayEstimated = false;
      const ofMinimum = d.autopay && d.minimum > 0 && Math.abs((d.payment || 0) - d.minimum) < 5e-3;
      if (d.autopay) {
        const auto = [...pays].reverse().find((p) => near(p.date, 5, 3));
        if (auto) Object.assign(next, { payment: ofMinimum ? d.minimum : round2(Math.max(auto.amount, d.minimum || 0)), entered: d.payment });
      }
      let D = dueDateIn(asOf.slice(0, 7), d.dueDay);
      if (D <= asOf) D = dueDateIn(addMonths(asOf.slice(0, 7), 1), d.dueDay);
      const regular = next.payment || d.minimum || 0;
      const enough = (p) => p.amount >= Math.min(regular, p.amount + Math.max(0, next.balance)) / 2;
      const countsFor = (p, due) => p.date >= addDays(due, d.autopay ? -5 : -20) && enough(p) || ofMinimum && p.amount > d.minimum - 5e-3 && !!statementClosed(d, due) && p.date > statementClosed(d, due);
      const madeFor = (due, list) => list.find((p) => p.date <= addDays(due, LATE_DAYS) && countsFor(p, due));
      const made = pays.find((p) => p.date <= D && countsFor(p, D));
      if (made && regular > 0) next.paidOn = { [D]: made };
      let L = dueDateIn(asOf.slice(0, 7), d.dueDay);
      if (L > asOf) L = dueDateIn(addMonths(asOf.slice(0, 7), -1), d.dueDay);
      if (L >= lateFrom && regular > 0 && d.minimum !== 0 && next.balance > 0 && mine.length && watched.has(d.paidFrom) && !madeFor(L, seenOut)) {
        const cardPaid = d.link ? !!(d.lastPayment?.date && madeFor(L, [d.lastPayment])) : !!(d.autopay && d.balanceAsOf >= L);
        next.late = [{ date: L, ...cardPaid ? { cardPaid } : {} }];
      }
    }
    return next;
  });
  for (const f of recurringCharges(data, out, used, watched, [...bills, ...debts])) bills.push(matchBill(f));
  const transactions = paidFor.size ? data.transactions.map((t) => paidFor.has(t) ? { ...t, ...paidFor.get(t) } : t) : data.transactions;
  return { ...data, bills, debts, utilities, transactions };
}
const BANK_WORDS = new Set([
  "debit",
  "credit",
  "purchase",
  "withdrawal",
  "check",
  "deposit",
  "transfer",
  "online",
  "mobile",
  "recurring",
  "card",
  "visa",
  "mastercard",
  "payment",
  "autopay",
  "web",
  "pos",
  "ach",
  "dda",
  "checkcard",
  "external",
  "withdraw",
  "bill",
  "pay"
]);
function recurringCharges(data, out, used, watched, known) {
  const asOf = data.profile.asOf;
  const everyday = new Set([...data.profile.everydayCategories || [], "Private", "Private (other)"]);
  const not = new Set((data.profile.notBills || []).map((k) => String(k).toLowerCase()));
  const knownWords = new Set(known.flatMap((r) => payeeWords(r)));
  const groups = new Map();
  for (const t of out) {
    if (used.has(t) || !watched.has(t.account) || t.date < addDays(asOf, -125)) continue;
    if (["Income", "Transfer", "Debt payment", "Occasions"].includes(t.category) || everyday.has(t.category)) continue;
    const key = merchantKey(t.description);
    if (!key || not.has(key)) continue;
    const g = `${t.account}|${key}`;
    (groups.get(g) || groups.set(g, []).get(g)).push(t);
  }
  const found = [];
  for (const list of groups.values()) {
    const last = list.sort((a, b) => a.date.localeCompare(b.date)).slice(-3);
    if (last.length < 3) continue;
    const gaps = [daysBetween(last[0].date, last[1].date), daysBetween(last[1].date, last[2].date)];
    const amounts = last.map((t) => -t.amount);
    const mid = [...amounts].sort((a, b) => a - b)[1];
    if (gaps.some((g) => g < 25 || g > 36) || amounts.some((a) => Math.abs(a - mid) > Math.max(2, mid * 0.15)) || daysBetween(last[2].date, asOf) > 40) continue;
    const latest = last[2];
    const words = payeeWords({ name: latest.description }).filter((w) => !BANK_WORDS.has(w));
    if (!words.length || words.some((w) => knownWords.has(w))) continue;
    const key = merchantKey(latest.description);
    found.push({
      id: `found-${key.replace(/[^a-z0-9]+/g, "-")}`,
      name: latest.description,
      amount: -latest.amount,
      dueDays: [Number(latest.date.slice(8))],
      everyMonths: 1,
      paidFrom: latest.account,
      category: latest.category,
      autopay: true,
      found: true,
      foundKey: key,
      _owner: (data.profile.accounts || []).find((a) => a.id === latest.account)?._owner || "joint",
      _private: 0
    });
  }
  return found;
}
function unexpectedThisWeek(data, today) {
  const sw = spendingWeek(data, today);
  const everyday = new Set([...data.profile.everydayCategories || [], "Private", PENDING_BUY]);
  const tx = (data.transactions || []).filter((t) => t.date >= sw.start && t.date <= sw.end && t.amount < 0 && !t.forBill && !t.forDebt && !["Income", "Transfer", "Debt payment", "Occasions"].includes(t.category) && !everyday.has(t.category));
  return { tx, total: round2(-tx.reduce((s, t) => s + t.amount, 0)) };
}
const SHOWS_WITHIN = 7;
const near1 = (a, b) => Math.abs(a - b) <= 1;
function withDoneSteps(data) {
  const asOf = data.profile.asOf;
  const payAcct = incomesOf(data.profile)[0]?.account || "main";
  const fromStep = (key) => {
    const [kind, ...rest] = key.split("-");
    const id = rest.join("-");
    if (kind === "xfer") return { from: payAcct, to: id };
    if (kind === "move") return { from: id, to: payAcct };
    if (kind === "dip") return { from: data.profile.emergencyFund?.account, to: id };
    if (kind === "extra") return { from: data.debts.find((d) => d.id === id)?.paidFrom || payAcct, to: id };
    return {};
  };
  const steps = [];
  for (const [payday, day] of Object.entries(data.checks || {})) {
    for (const [key, saved] of Object.entries(day || {})) {
      const v = typeof saved === "number" ? { amount: saved, ...fromStep(key), since: addDays(payday, -4) } : saved;
      if (!v || typeof v !== "object" || !(v.amount > 0) || !v.since || !v.from || !v.to) continue;
      if (addDays([v.since, addDays(payday, -1)].sort()[1], SHOWS_WITHIN + 1) < asOf) continue;
      steps.push({ payday, key, kind: key.split("-")[0], amount: v.amount, from: v.from, to: v.to, since: v.since, on: v.on || null, at: v.at || null });
    }
  }
  if (!steps.length) return data;
  steps.sort((a, b) => (a.kind === "extra") - (b.kind === "extra") || a.since.localeCompare(b.since) || a.key.localeCompare(b.key));
  const accounts = data.profile.accounts.map((a) => ({ ...a }));
  const debts = data.debts.map((d) => ({ ...d }));
  const account = (id) => accounts.find((a) => a.id === id && !a._limited);
  const debtOf = (id) => debts.find((d) => d.id === id && !d._limited);
  const tx = data.transactions || [];
  const used = new Set();
  const spendCats = new Set([...data.profile.everydayCategories || [], "Private", PENDING_BUY]);
  const oldestFirst = [...tx].sort((a, b) => a.date.localeCompare(b.date));
  const shown = (id, amount, since, names = []) => {
    const exact = (x) => Math.abs(x.amount - amount) < 5e-3;
    const fits = (x) => !used.has(x) && x.account === id && near1(x.amount, amount) && x.date >= since && x.date <= addDays(since, SHOWS_WITHIN + 1) && (!spendCats.has(x.category) || (x.pending || x.category === PENDING_BUY) && exact(x) || names.length && mentions(x, names));
    const t = oldestFirst.find((x) => fits(x) && exact(x)) || oldestFirst.find(fits);
    if (t) used.add(t);
    return t;
  };
  const notYet = (rec, amount, what) => {
    rec.balance = round2(rec.balance + amount);
    (rec.notYet ||= []).push({ amount: round2(amount), what });
  };
  const bankAt = new Map((data.links?.items || []).filter((i) => i.bankAt).map((i) => [i.item_id, i.bankAt]));
  const itemOf = new Map((data.links?.accounts || []).map((a) => [a.account_id, a.item_id]));
  const dayOf = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const balanceHasIt = (rec, s) => {
    const at = typeof rec?.link === "string" && bankAt.get(itemOf.get(rec.link));
    return !!at && (s.at ? at > s.at : !!s.on && dayOf(at) > s.on);
  };
  const asPayment = new Map();
  const done = [];
  for (const s of steps) {
    let pending = false;
    const notYetHere = (rec, amount, what) => {
      notYet(rec, amount, what);
      pending = true;
    };
    if (s.kind === "extra") {
      const from = account(s.from);
      const d = debtOf(s.to);
      if (!from || !d) continue;
      const out = shown(from.id, -s.amount, s.since, payeeWords(d));
      if (!out) notYetHere(from, -s.amount, `${d.name} payment`);
      const onCard = d.link ? !!(d.lastPayment?.date >= s.since && near1(d.lastPayment.amount, s.amount) || (data.cardTx || []).some((t) => t.target === d.id && t.amount > 0 && near1(t.amount, s.amount) && t.date >= s.since)) : (d.paidSince || []).some((p) => p.date >= s.since && near1(p.amount, s.amount)) || (out ? out.date <= d.balanceAsOf : !!(s.on && d.balanceAsOf > s.on));
      if (!onCard && d.balance > 0) notYetHere(d, -Math.min(s.amount, d.balance), "extra payment");
      if (out && !["Debt payment", "Transfer"].includes(out.category)) asPayment.set(out, d.id);
      done.push({ ...s, pending, label: `${money(s.amount)} to ${d.name}` });
    } else {
      const from = account(s.from);
      const to = account(s.to);
      if (from && !shown(from.id, -s.amount, s.since) && !balanceHasIt(from, s)) notYetHere(from, -s.amount, `moved to ${to?.name || "another account"}`);
      if (to && !shown(to.id, s.amount, s.since) && !balanceHasIt(to, s)) notYetHere(to, s.amount, `moved from ${from?.name || "another account"}`);
      done.push({ ...s, pending, label: `${money(s.amount)} to ${to?.name || "another account"}` });
    }
  }
  for (const r of [...accounts, ...debts]) if (r.notYet && Math.abs(r.notYet.reduce((t, x) => t + x.amount, 0)) < 5e-3) delete r.notYet;
  const transactions = tx.map((t) => asPayment.has(t) ? { ...t, category: "Debt payment", filedAs: t.filedAs || t.category, forDebt: asPayment.get(t), step: true } : used.has(t) ? { ...t, step: true } : t);
  return { ...data, profile: { ...data.profile, accounts }, debts, transactions, done };
}
function assemble(p) {
  const accounts = (p.accounts || []).map((a) => ({ ...a, live: !!a.link }));
  const acctIds = new Set(accounts.map((a) => a.id));
  const debtIds = new Set((p.debts || []).map((d) => d.id));
  const asOf = accounts.reduce((m, a) => a.asOf && a.asOf < m ? a.asOf : m, p.today);
  const profile = { ...p.settings, accounts, incomes: p.incomes?.length ? p.incomes : void 0, openItems: p.notes || [], asOf };
  const tx = p.transactions || [];
  return withDoneSteps(withMoneySent(withActualBills(withActualPay(withOwnTransfers({
    today: p.today,
    profile,
    debts: (p.debts || []).map((d) => ({ ...d, live: !!d.link })),
    bills: p.bills || [],
    subscriptions: p.subs || [],
    utilities: p.utilities || {},
    notes: p.notes || [],
    // Spending is figured from cash accounts; card activity shows on each card.
    transactions: tx.filter((t) => acctIds.has(t.account)),
    cardTx: tx.filter((t) => debtIds.has(t.account)).map((t) => ({ ...t, name: t.description, target: t.account })),
    history: (p.history || []).map((h) => ({ date: h.date, debt: Number(h.debt), cash: Number(h.cash), ...h.parts ? { parts: h.parts } : {} })),
    links: p.links || { items: [], accounts: [] },
    household: p.household || null,
    checks: p.checks || {}
  })))));
}
function ownPairs(data) {
  const cash = new Set((data.profile.accounts || []).map((a) => a.id));
  const tx = data.transactions || [];
  const ins = tx.filter((t) => t.amount > 0 && cash.has(t.account) && t.category !== "Income");
  const pair = new Map();
  for (const t of [...tx].filter((x) => x.amount < 0 && cash.has(x.account)).sort((a, b) => a.date.localeCompare(b.date))) {
    const u = ins.filter((x) => !pair.has(x) && x.account !== t.account && Math.abs(x.amount + t.amount) < 5e-3 && Math.abs(daysBetween(t.date, x.date)) <= 3).sort((a, b) => Math.abs(daysBetween(t.date, a.date)) - Math.abs(daysBetween(t.date, b.date)))[0];
    if (!u) continue;
    pair.set(u, t);
    pair.set(t, u);
  }
  return pair;
}
function withOwnTransfers(data) {
  const tx = data.transactions || [];
  const pair = ownPairs(data);
  if (![...pair.keys()].some((t) => t.category !== "Transfer")) return data;
  return { ...data, transactions: tx.map((t) => pair.has(t) && t.category !== "Transfer" ? { ...t, category: "Transfer", filedAs: t.category } : t) };
}
function withMoneySent(data) {
  const accounts = data.profile.accounts || [];
  const cash = new Set(accounts.map((a) => a.id));
  const last4 = (a) => (a.last4 ? [String(a.last4)] : String(a.name || "").match(/\d{4}/g) || []).filter((d) => /^\d{4}$/.test(d));
  const tx = data.transactions || [];
  const first = new Map();
  for (const t of tx) if (!(first.get(t.account) <= t.date)) first.set(t.account, t.date);
  let pair = null;
  const own = (t) => accounts.some((a) => a.id !== t.account && (!a.live || a._limited || !(first.get(a.id) <= t.date) || last4(a).some((d) => new RegExp(`${d}\\b`).test(t.description || "")))) || (pair ||= ownPairs(data)).has(t);
  const sent = (t) => t.amount < 0 && t.category === "Transfer" && t.source === "plaid" && !t.edited && cash.has(t.account) && !t.forBill && !t.forDebt && !own(t);
  const unnamed = (t) => merchantKey(t.description).split(" ").every((w) => BANK_WORDS.has(w));
  const relabel = (t) => !sent(t) ? t : t.pending && unnamed(t) ? { ...t, category: PENDING_BUY, filedAs: t.filedAs || "Transfer" } : { ...t, category: "Money sent", filedAs: t.filedAs || "Transfer" };
  if (!tx.some(sent)) return data;
  return { ...data, transactions: tx.map(relabel) };
}
const PENDING_BUY = "Pending purchase";
async function loadSeed(fetchText) {
  const [profile, debts, bills, subscriptions, utilities, tx, hist] = await Promise.all([
    fetchText("data/profile.json").then(JSON.parse),
    fetchText("data/debts.json").then(JSON.parse),
    fetchText("data/bills.json").then(JSON.parse),
    fetchText("data/subscriptions.json").then(JSON.parse),
    fetchText("data/utilities.json").then(JSON.parse),
    fetchText("data/transactions.csv"),
    fetchText("data/history.csv")
  ]);
  const history = parseCSV(hist).map((r) => ({ date: r.date, debt: Number(r.debt), cash: Number(r.cash) }));
  return { profile, debts, bills, subscriptions, utilities, transactions: parseCSV(tx), history };
}
export {
  DEFAULT_SCHEDULE,
  NOTIFY_KINDS,
  NOTIFY_TOPICS,
  PENDING_BUY,
  addDays,
  addMonths,
  assemble,
  billMonthly,
  budget,
  cashEvents,
  cashInBank,
  cashOutlook,
  cashPlanDaily,
  cleanSchedule,
  compareMoney,
  dayLabel,
  daysBetween,
  debtMoves,
  debtPlanDaily,
  dueWhen,
  earlyPaychecks,
  emergencyFundNow,
  fromFund,
  fullPayData,
  incomesOf,
  isoDate,
  lastWeekLeft,
  loadSeed,
  merchantKey,
  money,
  monthByMonth,
  monthLabel,
  monthlyIncome,
  nextOccurrence,
  parseCSV,
  parseDate,
  payDays,
  paychecks,
  paydayPlan,
  payeeWords,
  payoffOrder,
  payoffPlan,
  payoffRanker,
  pct,
  personData,
  planAhead,
  planFor,
  reminderPush,
  reminderText,
  reminders,
  scheduledPush,
  shareOf,
  spendingWeek,
  statementClosed,
  stepKeys,
  stepsDone,
  toUpdate,
  totals,
  unexpectedThisWeek,
  updateReminder,
  weekStartOf,
  weekdayOf,
  withActualBills,
  withActualPay,
  withDoneSteps,
  withMoneySent,
  withOwnTransfers
};
