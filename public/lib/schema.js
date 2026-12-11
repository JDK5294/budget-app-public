const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const KINDS = {
  account: {
    label: "Account",
    fields: [
      { k: "name", label: "Name", type: "text", req: true, max: 60, hint: 'For example "Checking 1234"' },
      { k: "kind", label: "Type", type: "select", options: [["checking", "Checking"], ["savings", "Savings"], ["cash", "Cash"]], def: "checking" },
      { k: "last4", label: "Last 4 digits", type: "text", max: 4, pattern: /^\d{0,4}$/ },
      { k: "balance", label: "Balance", type: "money", req: true, def: 0, min: -1e7 },
      { k: "asOf", label: "Balance as of", type: "date", def: "today" },
      { k: "role", label: "What it\u2019s for", type: "textarea", max: 300 }
    ]
  },
  debt: {
    label: "Debt",
    fields: [
      { k: "name", label: "Name", type: "text", req: true, max: 60, hint: 'For example "Store card"' },
      { k: "lender", label: "Lender", type: "text", max: 60 },
      { k: "type", label: "Type", type: "select", options: [["card", "Credit card"], ["loan", "Loan"], ["heloc", "Home equity line"], ["other", "Other"]], def: "card" },
      { k: "balance", label: "Balance owed", type: "money", req: true, def: 0, min: 0 },
      { k: "balanceAsOf", label: "Balance as of", type: "date", def: "today" },
      { k: "apr", label: "Interest rate (APR)", type: "percent", nullable: true },
      { k: "aprSource", label: "Where the rate came from", type: "select", options: [["actual", "A statement"], ["estimate", "A guess"], ["derived", "Worked out from history"]], def: "estimate" },
      { k: "payment", label: "What you pay each month", type: "money", min: 0, def: 0 },
      { k: "minimum", label: "Minimum payment", type: "money", min: 0, nullable: true },
      { k: "limit", label: "Credit limit", type: "money", min: 0, nullable: true },
      { k: "dueDay", label: "Due day of the month", type: "dueday", nullable: true },
      { k: "statementDay", label: "Statement closes on day", type: "dueday", nullable: true, hint: "For a card that can\u2019t link: the app asks for the new statement once it\u2019s out" },
      { k: "dueDayEstimated", label: "Due day is a guess", type: "bool" },
      { k: "paidFrom", label: "Paid from", type: "ref", to: "account", nullable: true },
      { k: "autopay", label: "Autopay", type: "bool" },
      { k: "payBefore", label: "Pay off before (skip the highest-interest order)", type: "ref", to: "debt", nullable: true, hint: "Leave empty to pay highest interest first" },
      { k: "promos", label: "Deferred-interest promos", type: "promos" },
      { k: "notes", label: "Notes", type: "textarea", max: 2e3 }
    ]
  },
  bill: {
    label: "Bill",
    fields: [
      { k: "name", label: "Name", type: "text", req: true, max: 60 },
      { k: "amount", label: "Amount", type: "money", req: true, min: 0 },
      { k: "category", label: "Category", type: "category", def: "Utilities" },
      { k: "everyMonths", label: "How often", type: "select", num: true, options: [[1, "Every month"], [2, "Every 2 months"], [3, "Every 3 months"], [4, "Every 4 months"], [6, "Twice a year"], [12, "Once a year"]], def: 1 },
      { k: "nextDue", label: "Next due date", type: "date", nullable: true, hint: "Needed for bills that aren\u2019t monthly" },
      { k: "dueDays", label: "Due day(s) of the month", type: "duedays", req: true, def: [1], hint: "For example 5, or 1, 15, or last" },
      { k: "paidFrom", label: "Paid from", type: "ref", to: "account", nullable: true },
      // Out of the vacation fund, not a paycheck (fromFund in plan.js). Shown with a vacation fund (needs).
      { k: "fromVacation", label: "Paid from the vacation fund", type: "bool", needs: "vacation", hint: "Not from a paycheck: nothing is set aside for it. On the Full pay plan it comes out of the fund, which is filled back up before any vacation money comes back." },
      { k: "autopay", label: "Autopay", type: "bool" },
      { k: "estimated", label: "Amount is a guess", type: "bool" },
      { k: "occasion", label: "Occasion (a gift or event: money is set aside the month before)", type: "bool" },
      { k: "notes", label: "Notes", type: "textarea", max: 2e3 },
      // The real amount of the next bill, entered before it's due (To-do page): the plans use it for that
      // due date only.
      { k: "billAmount", label: "This bill", type: "money", min: 0, nullable: true, hidden: true },
      { k: "billFor", label: "Due on", type: "date", nullable: true, hidden: true }
    ]
  },
  sub: {
    label: "Subscription",
    fields: [
      { k: "name", label: "Name", type: "text", req: true, max: 60 },
      { k: "amount", label: "Amount", type: "money", min: 0, nullable: true },
      { k: "often", label: "How often", type: "select", options: [["Monthly", "Monthly"], ["Yearly", "Yearly"], ["Weekly", "Weekly"], ["One time", "One time"], ["?", "Not sure"]], def: "Monthly" },
      { k: "day", label: "Day it charges", type: "text", max: 20 },
      { k: "chargedTo", label: "Charged to", type: "ref", to: "any", nullable: true },
      { k: "moveTo", label: "Move it to", type: "ref", to: "account", nullable: true },
      { k: "decision", label: "Decision", type: "select", options: [["", "(none yet)"], ["Keep", "Keep"], ["Cancel", "Cancel"], ["Move", "Move"], ["Downgraded", "Downgraded"], ["Cancelled", "Cancelled"], ["Gone", "Gone"]], def: "" },
      { k: "notes", label: "Notes", type: "textarea", max: 2e3 }
    ]
  },
  note: {
    label: "To-do",
    fields: [
      { k: "text", label: "To-do", type: "textarea", req: true, max: 500 },
      { k: "done", label: "Done", type: "bool" }
    ]
  },
  utility: {
    label: "Utility",
    fields: [
      { k: "name", label: "Name", type: "text", req: true, max: 60 },
      { k: "unit", label: "Usage unit", type: "text", max: 20, def: "kWh" },
      { k: "payMonthOffset", label: "A month\u2019s usage is paid", type: "select", num: true, options: [[0, "The same month"], [1, "The next month"]], def: 0 },
      { k: "months", label: "Bill by usage month", type: "months" },
      { k: "notes", label: "Notes (one per line)", type: "lines", max: 500 }
    ]
  },
  income: {
    label: "Pay",
    fields: [
      { k: "name", label: "Name", type: "text", req: true, max: 60, def: "Paycheck", hint: 'For example "Paycheck" or "Side job"' },
      { k: "amount", label: "Take-home per paycheck", type: "money", req: true, min: 0 },
      { k: "frequency", label: "How often", type: "select", options: [["weekly", "Every week"], ["biweekly", "Every 2 weeks"], ["semimonthly", "Twice a month"], ["monthly", "Once a month"]], def: "weekly" },
      { k: "weekday", label: "Payday", type: "select", options: WEEKDAYS.map((d) => [d, d]), def: "Friday", when: (v) => ["weekly", "biweekly"].includes(v.frequency) },
      { k: "days", label: "Paid on day(s) of the month", type: "duedays", hint: "For example 15, or 1, 15, or 15, last", when: (v) => ["semimonthly", "monthly"].includes(v.frequency) },
      { k: "firstPayDate", label: "One of the paydays", type: "date", nullable: true, hint: "Every 2 weeks: any one payday, past or coming, so the app knows which weeks" },
      { k: "account", label: "Lands in", type: "ref", to: "account", nullable: true },
      // The debt chart's Full pay line (fullPayData in plan.js): pay at its full amount from today on. The
      // plans themselves follow the real paychecks.
      { k: "fullAmount", label: "Take-home of a full paycheck", type: "money", min: 0, nullable: true, hint: "A full week\u2019s take-home, for the Full pay plan (switch at the top of Home). The plan follows your real paychecks." },
      { k: "vacation", label: "Vacation fund per full paycheck", type: "money", min: 0, nullable: true, hint: "Taken out after taxes and paid back at the start of each month. The Full pay plan counts it then." },
      {
        k: "vacationKeep",
        label: "Keep in the vacation fund",
        type: "money",
        min: 0,
        nullable: true,
        when: (v) => v.vacation > 0,
        hint: "Left there at all times for the bills paid from it: they come out of it, and it\u2019s filled back up before the rest comes back."
      }
    ]
  },
  settings: {
    label: "Income & budget",
    fields: [
      { k: "money", label: "Money", type: "select", household: true, def: "pooled", options: [["pooled", "Pooled: all our pay covers everything, one plan"], ["separate", "Separate: each of us covers our own, and splits what\u2019s joint"]] },
      { k: "split", label: "Joint bills and debts are split", type: "select", household: true, def: "equal", options: [["equal", "Evenly"], ["income", "By how much each of us makes"]] },
      { k: "weeklyEveryday", label: "Spending money per week", type: "money", min: 0, hint: "Groceries, gas, eating out and everything else day to day" },
      { k: "weekStart", label: "Spending money starts over on", type: "select", def: "", options: [["", "Payday"], ...WEEKDAYS.map((d) => [d, d])] },
      { k: "everydayAccount", label: "Spending money is kept in", type: "ref", to: "account" },
      { k: "everydayCategories", label: "Counts as spending money", type: "multi" },
      { k: "emergencyFund.target", label: "Emergency fund goal", type: "money", min: 0 },
      { k: "emergencyFund.floor", label: "Never let it dip below", type: "money", min: 0 },
      { k: "emergencyFund.maxPerPayday", label: "Fill it at most this much per payday", type: "money", min: 0, nullable: true },
      { k: "emergencyFund.account", label: "Emergency fund is kept in", type: "ref", to: "account" },
      { k: "emergencyFund.buffer.amount", label: "Extra buffer in the paycheck account", type: "money", min: 0 },
      { k: "roundTo", label: "Round transfers and extra payments to", type: "select", num: true, options: [[0.01, "The cent"], [1, "$1"], [5, "$5"], [10, "$10"], [20, "$20"], [50, "$50"], [100, "$100"]], def: 10 },
      { k: "rules", label: "Rules I\u2019m following (one per line)", type: "lines", max: 500 },
      { k: "categories", label: "Categories (one per line)", type: "lines", max: 40, hidden: true },
      // Monthly charges the app found that someone said aren't bills (merchant keys; see recurringCharges).
      { k: "notBills", label: "Not bills", type: "lines", max: 60, hidden: true }
    ]
  }
};
const TX_FIELDS = [
  { k: "date", label: "Date", type: "date", req: true, def: "today" },
  { k: "description", label: "Description", type: "text", req: true, max: 120 },
  { k: "amount", label: "Amount (negative = money out)", type: "money", req: true, min: -1e7 },
  { k: "account", label: "Account", type: "ref", to: "any", req: true },
  { k: "category", label: "Category", type: "category", req: true, def: "Other" },
  { k: "note", label: "Note", type: "text", max: 200 }
];
const DEFAULT_CATEGORIES = [
  "Groceries and household",
  "Dining out",
  "Gas stations",
  "Shopping",
  "Personal care",
  "Home improvement",
  "Auto",
  "Cash",
  "Other",
  "Utilities",
  "Subscriptions",
  "Insurance",
  "Debt payment",
  "Income",
  "Transfer",
  "Fees",
  "Occasions"
];
const getPath = (o, path) => path.split(".").reduce((x, k) => x == null ? void 0 : x[k], o);
function setPath(o, path, v) {
  const keys = path.split(".");
  let x = o;
  for (const k of keys.slice(0, -1)) x = x[k] = x[k] && typeof x[k] === "object" ? { ...x[k] } : {};
  x[keys[keys.length - 1]] = v;
}
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && (new Date(s + "T00:00:00Z")).toISOString().slice(0, 10) === s;
const round2 = (n) => Math.round(n * 100) / 100;
class InvalidError extends Error {
}
const fail = (f, msg) => {
  throw new InvalidError(`${f.label}: ${msg}`);
};
function cleanValue(f, v, refs = {}) {
  const empty = v === void 0 || v === null || v === "";
  if (empty && !["bool", "multi", "lines", "promos", "months", "duedays"].includes(f.type)) {
    if (f.type === "text" || f.type === "textarea") {
      if (f.req) fail(f, "required");
      return "";
    }
    if (f.nullable) return null;
    if (f.req) fail(f, "required");
    if (f.def !== void 0 && f.def !== "today") return f.def;
    return null;
  }
  switch (f.type) {
    case "text":
    case "textarea": {
      const s = String(v).trim();
      if (f.req && !s) fail(f, "required");
      if (s.length > (f.max || 120)) fail(f, `at most ${f.max || 120} characters`);
      if (f.pattern && !f.pattern.test(s)) fail(f, "not valid");
      return s;
    }
    case "money":
    case "number": {
      const n = Number(typeof v === "string" ? v.replace(/[$,\s]/g, "") : v);
      if (!Number.isFinite(n)) fail(f, "must be a number");
      if (n < (f.min ?? -1e9) || n > (f.max ?? 1e9)) fail(f, "out of range");
      return f.type === "money" ? round2(n) : n;
    }
    case "percent": {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1) fail(f, "must be between 0% and 100%");
      return Math.round(n * 1e6) / 1e6;
    }
    case "date":
      if (!isDate(v)) fail(f, "must be a date");
      return v;
    case "bool":
      return v === true || v === 1 || v === "1" || v === "on" || v === "true";
    case "select": {
      const val = f.num ? Number(v) : String(v);
      if (!f.options.some(([o]) => o === val)) fail(f, "not one of the choices");
      return val;
    }
    case "ref": {
      const ok = f.to === "any" ? refs.account?.has(v) || refs.debt?.has(v) : refs[f.to]?.has(v);
      if (!ok) fail(f, "pick one from the list");
      return v;
    }
    case "category": {
      const s = String(v).trim();
      if (!s || s.length > 40) fail(f, "pick a category");
      return s;
    }
    case "dueday": {
      if (v === "last") return "last";
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 31) fail(f, "a day from 1 to 31, or last");
      return n;
    }
    case "duedays": {
      const list = Array.isArray(v) ? v : String(v ?? "").split(/[,\s&]+/).filter(Boolean);
      const out = list.map((x) => cleanValue({ ...f, type: "dueday", req: true }, String(x).toLowerCase() === "last" ? "last" : x));
      if (f.req && !out.length) fail(f, "at least one day");
      if (out.length > 4) fail(f, "at most 4 days");
      return out;
    }
    case "multi": {
      const list = Array.isArray(v) ? v : [];
      if (list.length > 60 || list.some((x) => typeof x !== "string" || x.length > 40)) fail(f, "not valid");
      return [...new Set(list.map((x) => x.trim()).filter(Boolean))];
    }
    case "lines": {
      const list = Array.isArray(v) ? v : String(v ?? "").split("\n");
      const out = list.map((x) => String(x).trim()).filter(Boolean);
      if (out.length > 60 || out.some((x) => x.length > (f.max || 500))) fail(f, "too long");
      return out;
    }
    case "promos": {
      const list = Array.isArray(v) ? v : [];
      if (list.length > 10) fail(f, "at most 10");
      return list.map((p) => ({
        amount: cleanValue({ label: "Promo amount", type: "money", req: true, min: 0 }, p?.amount),
        deadline: cleanValue({ label: "Promo deadline", type: "date", req: true }, p?.deadline),
        deferredInterest: cleanValue({ label: "Back interest", type: "money", min: 0, nullable: true }, p?.deferredInterest) ?? 0
      }));
    }
    case "months": {
      const o = v && typeof v === "object" && !Array.isArray(v) ? v : {};
      const keys = Object.keys(o);
      if (keys.length > 48) fail(f, "at most 48 months");
      const out = {};
      for (const m of keys.sort()) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) fail(f, `bad month ${m}`);
        const x = o[m] || {};
        out[m] = {
          usage: x.usage === "" || x.usage == null ? null : cleanValue({ label: `${m} usage`, type: "number", min: 0 }, x.usage),
          amount: cleanValue({ label: `${m} bill`, type: "money", req: true, min: 0 }, x.amount),
          actual: cleanValue({ type: "bool" }, x.actual),
          // (What was estimated for a month before its real bill came: see cleanRecord.)
          ...x.estimate === "" || x.estimate == null ? {} : { estimate: cleanValue({ label: `${m} estimate`, type: "money", min: 0 }, x.estimate) }
        };
      }
      return out;
    }
    default:
      fail(f, "unknown field");
  }
  return null;
}
function cleanRecord(kind, input, base = {}, refs = {}, { today } = {}) {
  const spec = KINDS[kind];
  if (!spec) throw new InvalidError("Unknown kind of record.");
  const out = JSON.parse(JSON.stringify(base || {}));
  for (const f of spec.fields) {
    const has = getPath(input, f.k) !== void 0;
    if (!has && getPath(out, f.k) !== void 0) continue;
    let v = has ? getPath(input, f.k) : f.def === "today" ? today : f.def;
    if (v === void 0 && f.type === "bool") v = false;
    setPath(out, f.k, cleanValue(f, v, refs));
  }
  if (kind === "bill" && out.everyMonths > 1 && !out.nextDue) throw new InvalidError("Next due date: required for bills that aren\u2019t monthly");
  if (kind === "utility") {
    for (const [m, x] of Object.entries(out.months || {})) {
      const was = base?.months?.[m];
      if (x.actual && x.estimate == null && was && !was.actual && was.amount > 0) x.estimate = was.amount;
    }
  }
  if (kind === "income") {
    if (out.frequency === "biweekly" && !out.firstPayDate) throw new InvalidError("One of the paydays: needed for pay every 2 weeks (any one payday)");
    if (out.frequency === "semimonthly" && (out.days || []).length !== 2) throw new InvalidError("Paid on day(s) of the month: two days for pay twice a month, like 1, 15");
    if (out.frequency === "monthly" && (out.days || []).length !== 1) throw new InvalidError("Paid on day(s) of the month: one day for pay once a month");
  }
  return out;
}
const cleanTx = (input, base = {}, refs = {}, { today, limited } = {}) => {
  const fields = limited ? TX_FIELDS.filter((f) => ["category", "note"].includes(f.k)) : TX_FIELDS;
  const out = { ...base };
  for (const f of fields) {
    const has = input[f.k] !== void 0;
    if (!has && out[f.k] !== void 0) continue;
    const v = has ? input[f.k] : f.def === "today" ? today : f.def;
    out[f.k] = cleanValue(f, v, refs);
  }
  return out;
};
export {
  DEFAULT_CATEGORIES,
  InvalidError,
  KINDS,
  TX_FIELDS,
  WEEKDAYS,
  cleanRecord,
  cleanTx,
  cleanValue,
  getPath,
  setPath
};
