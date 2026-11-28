// Stripe sees only opaque booking and deposit identifiers. Restore the private
// management fragment on return using storage scoped to this browser tab.
const depositReturnKey = "liz.studio.deposit.book";
export function restoreDepositReturn() {
  const url = new URL(location.href);
  if (url.searchParams.get("deposit") !== "return") return;
  url.searchParams.delete("deposit");
  try {
    const key = sessionStorage.getItem(depositReturnKey);
    sessionStorage.removeItem(depositReturnKey);
    if (/^[a-f0-9]{64}$/.test(key || "")) url.hash = "manage=" + key;
  } catch {}
  history.replaceState(null, "", url.pathname + url.search + url.hash);
}
async function depositRequest(name, key) {
  const response = await fetch("/api/calendar/payments/" + name, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({key}),
    cache:"no-store", credentials:"same-origin",
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Deposit details are unavailable.");
  return data;
}
const depositStates = {
  paid:"Your deposit is paid. It stays with this reservation if you change the time.",
  processing:"Your payment is processing. Refresh the status before trying again.",
  closed:"This appointment has started. Online deposit payments are closed.",
  cancelled:"The reservation is cancelled. Online deposit payments are closed.",
  refund_review:"The studio received your deposit. Contact the studio about a refund for this cancelled reservation. Refunds are handled manually.",
  review:"Please contact the studio to reconcile this deposit.",
  unavailable:"Online deposits are currently unavailable. Your reservation details are saved.",
};
export async function renderDeposit(container, key) {
  container.replaceChildren();
  container.hidden = true;
  const panel = document.createElement("section");
  panel.setAttribute("aria-label","Reservation deposit");
  container.append(panel);
  const text = (tag, value) => {
    const element = document.createElement(tag); element.textContent = value; return element;
  };
  function show(data) {
    if (panel.parentElement !== container) return;
    container.hidden = data.state === "none";
    if (container.hidden) return;
    const price = new Intl.NumberFormat(undefined, {style:"currency", currency:"USD"}).format(data.amountCents / 100);
    const title = text("h3", price + " studio deposit");
    const status = text("p", depositStates[data.state] || "Your time is reserved. You can pay the deposit by card through Stripe.");
    status.setAttribute("role","status");
    panel.replaceChildren(title,status);
    if (data.state === "processing") {
      const refresh = text("button","Refresh payment status");
      refresh.type = "button";
      refresh.addEventListener("click", () => renderDeposit(container, key));
      panel.append(refresh);
    }
    if (data.state !== "unpaid") return;
    const button = text("button","Pay " + price + " deposit");
    button.type = "button";
    button.addEventListener("click", async () => {
      button.disabled = true;
      status.textContent = "Opening secure checkout…";
      try {
        const result = await depositRequest("checkout",key);
        if (!result.url) { show(result); return; }
        const target = new URL(result.url);
        if (target.origin !== "https://checkout.stripe.com" || target.username || target.password) throw Error("Checkout link is unavailable.");
        if (panel.parentElement !== container || !container.isConnected) return;
        try { sessionStorage.setItem(depositReturnKey,key); } catch {}
        location.assign(target.href);
      } catch (err) {
        status.textContent = err.message;
        button.disabled = false;
      }
    });
    panel.append(button, text("p","The studio handles refund requests directly."));
  }
  try { show(await depositRequest("status", key)); }
  catch {
    if (panel.parentElement !== container) return;
    container.hidden = false;
    const retry = text("button","Retry deposit status"); retry.type = "button";
    retry.onclick = () => renderDeposit(container,key);
    panel.replaceChildren(text("p","Deposit status is temporarily unavailable."),retry);
  }
}
