const b64u = (buf) => {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64u = (s) => {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b + "=".repeat((4 - b.length % 4) % 4)), (c) => c.charCodeAt(0));
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `Something went wrong (status ${r.status}).`);
  return out;
}
const passkeysWork = () => !!(window.PublicKeyCredential && navigator.credentials);
const friendly = (e) => new Error(
  e?.name === "NotAllowedError" ? "Cancelled (or this device has no passkey for this budget yet)." : e?.name === "InvalidStateError" ? "This device already has a passkey for you here. Use Sign in instead." : e?.name === "SecurityError" ? "Passkeys only work on the budget\u2019s own web address (https)." : e?.message || String(e)
);
async function createPasskey(body = {}) {
  const o = await post("/api/auth/register/options", body);
  let cred;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        ...o.options,
        challenge: unb64u(o.challenge),
        user: { ...o.options.user, id: unb64u(o.userHandle) },
        excludeCredentials: o.options.excludeCredentials.map((c) => ({ ...c, id: unb64u(c.id) }))
      }
    });
  } catch (e) {
    throw friendly(e);
  }
  return post("/api/auth/register/verify", {
    state: o.state,
    credential: {
      id: cred.id,
      rawId: b64u(cred.rawId),
      type: cred.type,
      response: { clientDataJSON: b64u(cred.response.clientDataJSON), attestationObject: b64u(cred.response.attestationObject) }
    }
  });
}
async function signInWithPasskey() {
  const o = await post("/api/auth/login/options");
  let cred;
  try {
    cred = await navigator.credentials.get({ publicKey: { ...o.options, challenge: unb64u(o.challenge) } });
  } catch (e) {
    throw friendly(e);
  }
  const r = cred.response;
  return post("/api/auth/login/verify", {
    state: o.state,
    credential: {
      id: cred.id,
      rawId: b64u(cred.rawId),
      type: cred.type,
      response: { clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.authenticatorData), signature: b64u(r.signature), userHandle: r.userHandle ? b64u(r.userHandle) : null }
    }
  });
}
async function authScreen({ invite, onDone }) {
  const view = document.getElementById("view");
  const status = await fetch("/api/auth/status", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  let info = null;
  if (invite) {
    try {
      info = await post("/api/auth/invite", { invite });
    } catch (e) {
      info = { error: e.message };
    }
  }
  document.getElementById("title").textContent = status?.household || "Budget";
  const signedInAs = status?.signedIn ? status.me.name : null;
  const screen = (title, text, form = "", after = "") => `<div class="auth card">
      <img src="/icon-192.png" alt="" width="56" height="56">
      <h2>${title}</h2>
      ${text ? `<p class="muted">${text}</p>` : ""}
      ${form ? `<form novalidate>${form}<p class="auth-error" role="alert" hidden></p></form>` : ""}
      ${after}
    </div>`;
  const field = (name, label, attrs = "") => `<label class="field">${label}<input name="${name}" ${attrs}></label>`;
  const unsupported = "This browser can\u2019t use passkeys. Open this page in an up-to-date Safari, Chrome or Edge (on iPhone: iOS 16 or later).";
  const screens = {
    signIn: () => screen(
      "Sign in",
      "With Face ID, Touch ID or your device\u2019s screen lock.",
      '<button type="submit" data-act="signin">Sign in</button>',
      `<p class="muted small">New here? Ask the person who set up this budget for an invite link.</p>
       ${status?.canRecover ? '<p class="small"><a href="#" data-go="recover">Locked out? Use the setup code</a></p>' : '<p class="muted small">Locked out? Whoever runs this budget can add a SETUP_CODE secret in the host\u2019s settings, then use it here.</p>'}`
    ),
    setup: () => screen(
      "Set up your budget",
      "From now on you\u2019ll sign in with Face ID (or your device\u2019s screen lock). The setup code is the SETUP_CODE secret you added in your host\u2019s settings.",
      `${field("name", "Your name", 'maxlength="40" autocomplete="given-name"')}${field("code", "Setup code", 'type="password" autocomplete="off"')}
       <button type="submit" data-act="setup">Set up Face ID</button>`
    ),
    noSetup: () => screen("Almost ready", "Add a secret named <strong>SETUP_CODE</strong> (12 or more characters, like a long password) in your host\u2019s settings, then reload this page. On Cloudflare: Workers &amp; Pages \u2192 this app \u2192 Settings \u2192 Variables and Secrets \u2192 Add \u2192 Secret."),
    recover: () => screen(
      "Use the setup code",
      "Sets up Face ID on this device for the person who set up the budget.",
      `${field("code", "Setup code", 'type="password" autocomplete="off"')}<button type="submit" data-act="recover">Set up Face ID</button>`,
      '<p class="small"><a href="#" data-go="signIn">Back to sign in</a></p>'
    ),
    join: () => screen(
      "You\u2019re invited",
      `${info.by ? `${esc(info.by)} invited you` : "You\u2019re invited"} to share ${esc(status?.household === "Budget" ? "their budget" : status?.household)}. You\u2019ll sign in with Face ID (or your device\u2019s screen lock): nothing to remember.`,
      `${signedInAs ? `<div class="alert warn small">This device is signed in as ${esc(signedInAs)}. Joining adds a new person. <a href="#" data-act-link="stay">Stay signed in as ${esc(signedInAs)}</a></div>` : ""}
       ${field("name", "Your name", `maxlength="40" autocomplete="given-name" value="${esc(info.name || "")}"`)}
       <button type="submit" data-act="join">Set up Face ID</button>`
    ),
    device: () => screen(
      "Add this device",
      `Sets up Face ID (or this device\u2019s screen lock) so ${esc(info.name || "you")} can sign in here.`,
      '<button type="submit" data-act="device">Set up Face ID</button>'
    ),
    badInvite: () => screen(
      "This link doesn\u2019t work",
      esc(info.error),
      "",
      `<div class="controls">${signedInAs ? '<button data-act-link="stay">Open the budget</button>' : '<button data-go="signIn">Sign in</button>'}</div>`
    )
  };
  const draw = (name) => {
    view.innerHTML = passkeysWork() || name === "noSetup" || name === "badInvite" ? screens[name]() : screen("Can\u2019t sign in here", unsupported);
    const form = view.querySelector("form");
    const err = view.querySelector(".auth-error");
    view.querySelectorAll("[data-go]").forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        draw(a.dataset.go);
      };
    });
    view.querySelectorAll('[data-act-link="stay"]').forEach((a) => {
      a.onclick = (e) => {
        e.preventDefault();
        onDone();
      };
    });
    form?.querySelector("input")?.focus();
    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("button[type=submit]");
      const v = (n) => form.elements[n]?.value.trim() || "";
      err.hidden = true;
      btn.disabled = true;
      try {
        const act = btn.dataset.act;
        if (act === "signin") await signInWithPasskey();
        if (act === "setup") await createPasskey({ name: v("name"), code: v("code") });
        if (act === "recover") await createPasskey({ code: v("code") });
        if (act === "join" || act === "device") await createPasskey({ invite, name: v("name") });
        await onDone();
      } catch (x) {
        err.textContent = x.message;
        err.hidden = false;
        btn.disabled = false;
      }
    });
  };
  if (invite) draw(info.error ? "badInvite" : info.kind === "device" ? "device" : "join");
  else if (status?.setupNeeded) draw(status.canSetup ? "setup" : "noSetup");
  else draw("signIn");
}
export {
  authScreen,
  createPasskey,
  passkeysWork,
  signInWithPasskey
};
