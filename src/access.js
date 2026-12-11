import { KINDS, getPath, setPath, InvalidError } from "../public/lib/schema.js";
const OWNED = ["account", "debt", "bill", "sub", "note", "income"];
const MINE_BY_DEFAULT = ["account", "debt", "sub", "note", "income"];
const ALWAYS_SHARED = ["income"];
const HIDDEN_REF = "_hidden";
const HIDE = { "": 0, private: 1, hidden: 2 };
function accessOf(doc, me) {
  if (!me || doc._owner === me.id || doc._owner === "joint" || !doc._private) return "full";
  return doc._private === 2 ? "balance" : null;
}
const RANK = { full: 2, balance: 1 };
function accessById(docs, me) {
  const out = new Map();
  for (const d of docs) {
    if (d.kind !== "account" && d.kind !== "debt") continue;
    const a = accessOf(d, me);
    if (!out.has(d.id) || (RANK[a] || 0) < (RANK[out.get(d.id)] || 0)) out.set(d.id, a);
  }
  return out;
}
const BALANCE_FIELDS = {
  account: ["name", "kind", "balance", "asOf", "link"],
  debt: [
    "name",
    "type",
    "balance",
    "balanceAsOf",
    "apr",
    "aprSource",
    "payment",
    "minimum",
    "limit",
    "dueDay",
    "dueDayEstimated",
    "autopay",
    "paidFrom",
    "payBefore",
    "start",
    "link",
    "liveAt"
  ]
};
function balanceView(kind, doc) {
  const out = { id: doc.id };
  for (const k of BALANCE_FIELDS[kind] || ["name"]) if (doc[k] !== void 0) out[k] = doc[k];
  if (out.link) out.link = true;
  return { ...out, _owner: doc._owner, _private: doc._private, _limited: true };
}
const refKeys = (kind) => (KINDS[kind]?.fields || []).filter((f) => f.type === "ref").map((f) => f.k);
const refValues = (kind, doc) => refKeys(kind).map((k) => getPath(doc, k)).filter(Boolean);
function hideRefs(kind, doc, visible) {
  for (const k of refKeys(kind)) {
    const v = getPath(doc, k);
    if (v && !visible.has(v)) setPath(doc, k, HIDDEN_REF);
  }
  return doc;
}
function keepHiddenRefs(kind, input, base) {
  for (const k of refKeys(kind)) if (getPath(input, k) === HIDDEN_REF) setPath(input, k, getPath(base, k) ?? null);
  return input;
}
function txFor(t, acc, me, everyday) {
  if (me ? acc !== "full" : acc === null || acc === "balance") return null;
  if (!me || !t.hidden || t.hiddenBy === me.id) return t;
  if (t.hidden === "hidden") return null;
  const category = ["Income", "Transfer"].includes(t.category) ? t.category : everyday.has(t.category) ? "Private" : "Private (other)";
  return { id: t.id, account: t.account, date: t.date, description: "Private", amount: t.amount, category, pending: t.pending, edited: false, source: t.source, note: "", hidden: null, hiddenBy: null, private: true };
}
function ownership(kind, input, cur, me, members) {
  if (!OWNED.includes(kind)) return { owner: cur?._owner ?? "joint", priv: 0 };
  const has = (v) => v !== void 0 && v !== null && v !== "";
  let owner = cur ? cur._owner : me && MINE_BY_DEFAULT.includes(kind) ? me.id : "joint";
  let priv = cur ? cur._private : 0;
  if (has(input._owner)) {
    if (input._owner !== "joint" && !members.some((m) => m.id === input._owner)) throw new InvalidError("Belongs to: pick someone in the household.");
    owner = input._owner;
  }
  if (has(input._private)) {
    priv = Number(input._private);
    if (![0, 1, 2].includes(priv) || priv === 2 && !["account", "debt"].includes(kind)) throw new InvalidError("Who sees it: not one of the choices.");
    if (priv && ALWAYS_SHARED.includes(kind)) throw new InvalidError("Pay is always seen by the household (the plans need it).");
  }
  if (!me) return { owner, priv };
  const ownerName = members.find((m) => m.id === cur?._owner)?.name;
  if (cur && (owner !== cur._owner || priv !== cur._private) && ownerName && cur._owner !== me.id) {
    throw new InvalidError(`Only ${ownerName} can change whose this is or who sees it.`);
  }
  if (owner === "joint" && priv) throw new InvalidError("Joint things are seen by everyone in the household.");
  if (priv && owner !== me.id) throw new InvalidError("Only the person it belongs to can keep it to themselves.");
  return { owner, priv };
}
export {
  HIDDEN_REF,
  HIDE,
  OWNED,
  accessById,
  accessOf,
  balanceView,
  hideRefs,
  keepHiddenRefs,
  ownership,
  refValues,
  txFor
};
