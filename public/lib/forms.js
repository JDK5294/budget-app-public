import { getPath, setPath } from "./schema.js";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (ym) => `${MONTHS[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
const num = (v) => v == null || v === "" ? "" : String(Math.round(Number(v) * 100) / 100);
function input(f, v, ctx) {
  const id = `f-${f.k.replace(/\./g, "-")}`;
  const name = `name="${esc(f.k)}" id="${id}"`;
  switch (f.type) {
    case "textarea":
      return `<textarea ${name} rows="3" maxlength="${f.max || 2e3}">${esc(v)}</textarea>`;
    case "lines":
      return `<textarea ${name} rows="5">${esc((v || []).join("\n"))}</textarea>`;
    case "money":
      return `<div class="affix"><span>$</span><input ${name} type="text" inputmode="decimal" value="${esc(num(v))}" autocomplete="off"></div>`;
    case "number":
      return `<input ${name} type="text" inputmode="decimal" value="${esc(v ?? "")}">`;
    case "percent":
      return `<div class="affix suffix"><input ${name} type="text" inputmode="decimal" value="${v == null ? "" : esc(Math.round(v * 1e6) / 1e4)}"><span>%</span></div>`;
    case "date":
      return `<input ${name} type="date" value="${esc(v || "")}">`;
    case "bool":
      return `<label class="check-row"><input ${name} type="checkbox" ${v ? "checked" : ""}><span>${esc(f.label)}</span></label>`;
    case "select":
      return `<select ${name}>${f.options.map(([o, l]) => `<option value="${esc(o)}" ${String(o) === String(v ?? f.def ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
    case "ref": {
      const list = (ctx.refs?.[f.to] || []).filter(([rid]) => rid !== ctx.selfId);
      const kept = v != null && v !== "" && !list.some(([o]) => o === v) ? `<option value="${esc(v)}" selected>${v === "_hidden" ? "Not shared with you" : esc(v)}</option>` : "";
      return `<select ${name}>${f.nullable || v == null ? `<option value="">${f.nullable ? "(none)" : "Pick one"}</option>` : ""}${kept}${list.map(([o, l]) => `<option value="${esc(o)}" ${o === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
    }
    case "category": {
      const cats = [...new Set([...ctx.categories || [], ...v ? [v] : []])].sort();
      return `<select ${name} data-category>${cats.map((c) => `<option value="${esc(c)}" ${c === v ? "selected" : ""}>${esc(c)}</option>`).join("")}<option value="__new">New category\u2026</option></select>
        <input type="text" name="${esc(f.k)}__new" placeholder="New category name" maxlength="40" hidden autocomplete="off">`;
    }
    case "dueday":
      return `<select ${name}>${f.nullable ? '<option value="">(none)</option>' : ""}${Array.from({ length: 31 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${d === v ? "selected" : ""}>${d}</option>`).join("")}<option value="last" ${v === "last" ? "selected" : ""}>Last day of the month</option></select>`;
    case "duedays":
      return `<input ${name} type="text" value="${esc((v || []).join(", "))}" autocomplete="off">`;
    case "multi":
      return `<div class="multi" data-multi="${esc(f.k)}">${(ctx.categories || []).map((c) => `<label class="check-row"><input type="checkbox" value="${esc(c)}" ${(v || []).includes(c) ? "checked" : ""}><span>${esc(c)}</span></label>`).join("")}</div>`;
    case "promos":
      return `<div class="rows" data-rows="promos">${(v || []).map((p) => promoRow(p)).join("")}</div><button type="button" class="ghost small" data-add-row="promos">+ Add a promo</button>`;
    case "months":
      return `<div class="row-edit months-head" aria-hidden="true"><span>Month</span><span>Usage</span><span>Bill</span><span>Actual</span><span></span></div>
        <div class="rows" data-rows="months">${Object.entries(v || {}).map(([m, x]) => monthRow(m, x)).join("")}</div>
        <div class="controls"><input type="month" data-new-month><button type="button" class="ghost small" data-add-row="months">+ Add month</button></div>`;
    default:
      return `<input ${name} type="text" value="${esc(v ?? "")}" maxlength="${f.max || 120}" autocomplete="off">`;
  }
}
const promoRow = (p = {}) => `<div class="row-edit" data-row>
  <div class="affix"><span>$</span><input data-p="amount" inputmode="decimal" placeholder="Amount" value="${esc(num(p.amount))}"></div>
  <input data-p="deadline" type="date" value="${esc(p.deadline || "")}" aria-label="Pay in full by">
  <div class="affix"><span>$</span><input data-p="deferredInterest" inputmode="decimal" placeholder="Back interest" value="${esc(num(p.deferredInterest))}"></div>
  <button type="button" class="ghost small" data-del-row aria-label="Remove">\u2715</button></div>`;
const monthRow = (m, x = {}) => `<div class="row-edit" data-row data-month="${esc(m)}" data-estimate="${esc(x.estimate ?? "")}">
  <span class="mlabel">${esc(monthName(m))}</span>
  <input data-p="usage" inputmode="decimal" placeholder="Usage" value="${esc(x.usage ?? "")}">
  <div class="affix"><span>$</span><input data-p="amount" inputmode="decimal" placeholder="Bill" value="${esc(num(x.amount))}"></div>
  <label class="check-row tight" title="Actual bill (not an estimate)"><input data-p="actual" type="checkbox" ${x.actual ? "checked" : ""} aria-label="Actual bill"></label>
  <button type="button" class="ghost small" data-del-row aria-label="Remove">\u2715</button></div>`;
function read(form, fields) {
  const out = {};
  for (const f of fields) {
    if (f.readonly) continue;
    const el = form.elements.namedItem(f.k);
    let v;
    switch (f.type) {
      case "bool":
        v = !!el?.checked;
        break;
      case "percent":
        v = el.value.trim() === "" ? null : Number(el.value.replace(/[%,\s]/g, "")) / 100;
        break;
      case "select":
        v = f.num ? Number(el.value) : el.value;
        break;
      case "ref":
      case "dueday":
        v = el.value === "" ? null : el.value === "last" ? "last" : f.type === "dueday" ? Number(el.value) : el.value;
        break;
      case "multi":
        v = [...form.querySelectorAll(`[data-multi="${f.k}"] input:checked`)].map((c) => c.value);
        break;
      case "category":
        v = el.value === "__new" ? form.elements.namedItem(`${f.k}__new`).value : el.value;
        break;
      case "lines":
        v = el.value.split("\n");
        break;
      case "promos":
        v = [...form.querySelectorAll('[data-rows="promos"] [data-row]')].map((r) => ({
          amount: r.querySelector("[data-p=amount]").value,
          deadline: r.querySelector("[data-p=deadline]").value,
          deferredInterest: r.querySelector("[data-p=deferredInterest]").value
        }));
        break;
      case "months":
        v = Object.fromEntries([...form.querySelectorAll('[data-rows="months"] [data-row]')].map((r) => [r.dataset.month, {
          usage: r.querySelector("[data-p=usage]").value,
          amount: r.querySelector("[data-p=amount]").value,
          actual: r.querySelector("[data-p=actual]").checked,
          estimate: r.dataset.estimate
          // (kept as it was)
        }]));
        break;
      default:
        v = el ? el.value : void 0;
    }
    if (v !== void 0) setPath(out, f.k, v);
  }
  return out;
}
function openSheet(opts) {
  const { title, intro = "", fields, value = {}, onSave, onDelete, deleteLabel = "Delete", saveLabel = "Save", extra = "" } = opts;
  const dlg = document.createElement("dialog");
  dlg.className = "sheet";
  dlg.innerHTML = `<form method="dialog" novalidate>
    <div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="icon" data-close aria-label="Close">\u2715</button></div>
    <div class="sheet-body">
      ${intro ? `<div class="sheet-intro">${intro}</div>` : ""}
      ${fields.map((f, i) => {
    const v = getPath(value, f.k);
    const at = `data-f="${i}"${f.when && !f.when(value) ? " hidden" : ""}`;
    if (f.readonly) return `<div class="field" ${at}><span class="flabel">${esc(f.label)}</span><div>${esc(f.show ? f.show(v) : v)}</div></div>`;
    if (f.type === "bool") return `<div class="field" ${at}>${input(f, v, opts)}${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ""}</div>`;
    return `<div class="field" ${at}><label class="flabel" for="f-${esc(f.k.replace(/\./g, "-"))}">${esc(f.label)}</label>${input(f, v, opts)}${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ""}</div>`;
  }).join("")}
      ${extra}
      <p class="sheet-error" role="alert" hidden></p>
    </div>
    <div class="sheet-foot">${onDelete ? `<button type="button" class="ghost danger" data-delete>${esc(deleteLabel)}</button>` : "<span></span>"}<button type="submit" data-save>${esc(saveLabel)}</button></div>
  </form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector("form");
  const err = dlg.querySelector(".sheet-error");
  const busy = (on) => dlg.querySelectorAll(".sheet-foot button").forEach((b) => {
    b.disabled = on;
  });
  const show = (e) => {
    err.textContent = e?.message || String(e);
    err.hidden = false;
    err.scrollIntoView({ block: "nearest" });
  };
  return new Promise((resolve) => {
    const close = () => {
      dlg.close();
      dlg.remove();
      resolve();
    };
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg || e.target.closest("[data-close]")) return close();
      const add = e.target.closest("[data-add-row]");
      if (add?.dataset.addRow === "promos") form.querySelector('[data-rows="promos"]').insertAdjacentHTML("beforeend", promoRow());
      if (add?.dataset.addRow === "months") {
        const m = form.querySelector("[data-new-month]").value;
        if (m && !form.querySelector(`[data-month="${m}"]`)) {
          const rows = [...form.querySelectorAll('[data-rows="months"] [data-row]')];
          const after = rows.filter((r) => r.dataset.month < m).pop();
          if (after) after.insertAdjacentHTML("afterend", monthRow(m));
          else form.querySelector('[data-rows="months"]').insertAdjacentHTML("afterbegin", monthRow(m));
        }
      }
      if (e.target.closest("[data-del-row]")) e.target.closest("[data-row]").remove();
    });
    const values = () => {
      const v = read(form, fields);
      for (const f of fields) if (f.when && !f.when({ ...value, ...v })) setPath(v, f.k, f.off);
      return v;
    };
    form.addEventListener("change", (e) => {
      if (e.target.matches("[data-category]")) {
        const box = form.elements.namedItem(`${e.target.name}__new`);
        box.hidden = e.target.value !== "__new";
        if (!box.hidden) box.focus();
      }
      const v = { ...value, ...read(form, fields) };
      fields.forEach((f, i) => {
        if (f.when) form.querySelector(`[data-f="${i}"]`).hidden = !f.when(v);
      });
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      busy(true);
      try {
        await onSave(values(), form);
        close();
      } catch (x) {
        show(x);
        busy(false);
      }
    });
    dlg.querySelector("[data-delete]")?.addEventListener("click", async () => {
      if (!confirm(`${deleteLabel}?`)) return;
      busy(true);
      try {
        await onDelete();
        close();
      } catch (x) {
        show(x);
        busy(false);
      }
    });
    dlg.showModal();
    const first = form.querySelector(".sheet-body input:not([type=checkbox]), .sheet-body textarea");
    if (first && !matchMedia("(pointer: coarse)").matches) first.focus();
  });
}
export {
  openSheet
};
