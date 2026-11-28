// Optional USD deposits. The management capability is never sent to Stripe.
const payHex64 = /^[a-f0-9]{64}$/;
const paySessionId = /^cs_(live|test)_[a-zA-Z0-9]{1,220}$/;
const payWebhookTypes = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);
const payEncoder = new TextEncoder();

class PayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function payRetry() {
  return new PayError(
    503,
    "Deposit verification is temporarily unavailable. Your reservation is saved. Try again in a moment.",
  );
}
function payContext(env, options = {}) {
  let origin = "";
  try {
    const u = new URL(env.STRIPE_PUBLIC_ORIGIN || env.PUBLIC_URL);
    if (u.protocol === "https:" && !u.username && !u.password)
      origin = u.origin;
  } catch {}
  const mode = /^(?:sk|rk)_(live|test)_/.exec(env.STRIPE_SECRET_KEY || "")?.[1];
  return {
    env,
    origin,
    mode,
    now: options.now ?? Math.floor(Date.now() / 1000),
    fetcher: options.fetcher ?? fetch,
    configured: Boolean(origin && mode && env.STRIPE_WEBHOOK_SECRET),
  };
}
function payReply(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function payAmount(cents) {
  return Number.isInteger(cents) && cents >= 50 && cents <= 1_000_000
    ? cents
    : 0;
}
async function payBody(req, maxBytes) {
  if (
    req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    throw new PayError(415, "Use a JSON request.");
  }
  if (!req.body || Number(req.headers.get("content-length")) > maxBytes) {
    throw new PayError(413, "Invalid request size.");
  }
  const reader = req.body.getReader(),
    parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new PayError(413, "Request is too large.");
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
function payJson(bytes) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new PayError(400, "Invalid JSON.");
  }
}
async function payBooking(store, key) {
  if (typeof key !== "string" || !payHex64.test(key))
    throw new PayError(404, "Reservation not found.");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    payEncoder.encode("booking:" + key),
  );
  const id = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const row = await store.get("b:" + id);
  if (!row || row.data.demo) throw new PayError(404, "Reservation not found.");
  return row;
}
function payOp(id, row, data, now) {
  const key = "deposit:" + id,
    version = row?.version ?? 0;
  if (!data) return { key, version };
  const closing =
    data.cancelledAt && ["creating", "open", "processing"].includes(data.state);
  return {
    key,
    version,
    put: {
      kind: closing ? "deposit-close" : "deposit",
      stamp: closing ? now + 300 : now,
      expires: 0,
      data,
    },
  };
}
// Include this operation in the same atomic write set as the calendar cancellation.
// Its version guard serializes simultaneous creation and guarantees a durable marker
// even if the Lambda stops between the reservation commit and the first Stripe call.
export async function depositCancellationOp(
  store,
  bookingId,
  now = Math.floor(Date.now() / 1000),
) {
  const row = await store.get("deposit:" + bookingId);
  return payOp(
    bookingId,
    row,
    row && { ...row.data, cancelledAt: row.data.cancelledAt || now },
    now,
  );
}
async function paySave(store, id, row, data, now, bookingRow) {
  const changes = [payOp(id, row, data, now)];
  if (bookingRow) changes.push({ key: "b:" + id, version: bookingRow.version });
  return store.commit(changes);
}
function payStatus(booking, row, ctx) {
  const dep = row?.data;
  const cents = dep?.cents ?? payAmount(booking.depositCents);
  let state = "unpaid";
  if (!cents) state = "none";
  else if (dep?.state === "paid")
    state =
      booking.status === "cancelled" || dep.cancelledAt
        ? "refund_review"
        : "paid";
  else if (booking.status === "cancelled" || dep?.cancelledAt)
    state = "cancelled";
  else if (booking.start <= ctx.now) state = "closed";
  else if (!ctx.configured || (dep && dep.mode !== ctx.mode))
    state = "unavailable";
  else if (dep?.state === "processing") state = "processing";
  else if (dep?.state === "creating" && ctx.now - dep.began >= 23 * 3600)
    state = "review";
  return { state, amountCents: cents, currency: "usd" };
}
function payCheckoutUrl(raw) {
  try {
    const u = new URL(raw);
    if (
      u.origin === "https://checkout.stripe.com" &&
      !u.username &&
      !u.password
    )
      return u.href;
  } catch {}
  throw payRetry();
}
async function payStripe(ctx, suffix, params, idem) {
  const headers = { Authorization: "Bearer " + ctx.env.STRIPE_SECRET_KEY };
  if (idem) headers["Idempotency-Key"] = idem;
  if (params) headers["Content-Type"] = "application/x-www-form-urlencoded";
  try {
    const response = await ctx.fetcher(
      "https://api.stripe.com/v1/checkout/sessions" + suffix,
      {
        method: params ? "POST" : "GET",
        headers,
        body: params?.toString(),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) throw payRetry();
    return await response.json();
  } catch {
    throw payRetry();
  }
}
function payMatches(s, dep, id) {
  return (
    s?.object === "checkout.session" &&
    typeof s.id === "string" &&
    paySessionId.test(s.id) &&
    s.id.startsWith("cs_" + dep.mode + "_") &&
    s.livemode === (dep.mode === "live") &&
    s.mode === "payment" &&
    s.currency === "usd" &&
    s.amount_total === dep.cents &&
    s.client_reference_id === id &&
    s.metadata?.booking_id === id &&
    s.metadata?.deposit_attempt === dep.nonce &&
    s.metadata?.booking_revision === String(dep.revision)
  );
}
async function payRemote(ctx, id, dep) {
  if (!ctx.configured || dep.mode !== ctx.mode) throw payRetry();
  if (dep.sid) return payStripe(ctx, "/" + dep.sid);
  // Stripe may prune idempotency keys after 24h. Never blindly recreate a checkout
  // after an ambiguous request crosses that boundary. A matching webhook can recover it.
  if (ctx.now - dep.began >= 23 * 3600) {
    throw new PayError(
      409,
      "Please contact the studio to reconcile this deposit before trying again.",
    );
  }
  const back = dep.origin + "/reservations?deposit=return";
  const params = new URLSearchParams({
    mode: "payment",
    "payment_method_types[0]": "card",
    client_reference_id: id,
    success_url: back,
    cancel_url: back,
    "metadata[booking_id]": id,
    "metadata[deposit_attempt]": dep.nonce,
    "metadata[booking_revision]": String(dep.revision),
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(dep.cents),
    "line_items[0][price_data][product_data][name]":
      dep.title + " — reservation deposit",
  });
  return payStripe(
    ctx,
    "",
    params,
    "liz-deposit-" + id + "-" + dep.revision + "-" + dep.nonce,
  );
}
async function payApplySession(store, ctx, id, row, s) {
  const dep = row.data;
  if (!payMatches(s, dep, id) || (dep.sid && s.id !== dep.sid))
    throw payRetry();
  if (dep.state === "paid") return true;
  let state,
    intent = dep.intent || "";
  if (
    s.status === "complete" &&
    s.payment_status === "paid" &&
    /^pi_[A-Za-z0-9]+$/.test(s.payment_intent)
  ) {
    state = "paid";
    intent = s.payment_intent;
  } else if (s.status === "expired" && s.payment_status === "unpaid")
    state = "expired";
  else if (s.status === "complete" && s.payment_status === "unpaid")
    state = "processing";
  else if (s.status === "open" && s.payment_status === "unpaid") state = "open";
  else throw payRetry();
  // Expiration is terminal. Never revive a stale 'open' response received out of order.
  if (
    (dep.state === "expired" || dep.state === "processing") &&
    state === "open"
  )
    return true;
  if (state === dep.state && dep.sid === s.id) return true;
  const changes = { ...dep, sid: s.id, state, intent };
  if (state === "paid") changes.paidAt = ctx.now;
  return paySave(store, id, row, changes, ctx.now);
}
async function payGuest(store, ctx, key, action) {
  for (let retry = 0; retry < 8; retry++) {
    const bookingRow = await payBooking(store, key),
      b = bookingRow.data;
    const row = await store.get("deposit:" + b.id),
      dep = row?.data;
    const view = payStatus(b, row, ctx);
    if (action === "status") {
      // A return from Stripe may precede its webhook. Retrieve the known session.
      if (
        b.status === "cancelled" &&
        dep &&
        (!dep.cancelledAt ||
          ["creating", "open", "processing"].includes(dep.state))
      ) {
        await closeDepositForCancellation(store, ctx.env, b, ctx);
        return payStatus(b, await store.get("deposit:" + b.id), ctx);
      }
      if (
        dep?.sid &&
        ["open", "processing"].includes(dep.state) &&
        ctx.configured &&
        dep.mode === ctx.mode
      ) {
        const s = await payRemote(ctx, b.id, dep);
        if (!(await payApplySession(store, ctx, b.id, row, s))) continue;
        return payStatus(b, await store.get("deposit:" + b.id), ctx);
      }
      return view;
    }
    if (view.state === "paid" || view.state === "refund_review") return view;
    if (view.state !== "unpaid")
      throw new PayError(409, "Checkout is unavailable for this reservation.");
    if (!dep || dep.state === "expired") {
      const next = {
        state: "creating",
        nonce: crypto.randomUUID(),
        revision: b.revision,
        began: ctx.now,
        title: String(b.serviceTitle || "Face painting").slice(0, 100),
        origin: ctx.origin,
        mode: ctx.mode,
        cents: view.amountCents,
        sid: "",
      };
      await paySave(store, b.id, row, next, ctx.now, bookingRow);
      continue;
    }
    const s = await payRemote(ctx, b.id, dep);
    if (!(await payApplySession(store, ctx, b.id, row, s))) continue;
    const latestBooking = await store.get("b:" + b.id),
      latestRow = await store.get("deposit:" + b.id);
    if (!latestBooking) throw new PayError(404, "Reservation not found.");
    const latest = payStatus(latestBooking.data, latestRow, ctx);
    if (latest.state === "cancelled") {
      await closeDepositForCancellation(
        store,
        ctx.env,
        latestBooking.data,
        ctx,
      );
      return latest;
    }
    if (latest.state !== "unpaid") return latest;
    if (
      latestRow.data.state === "open" &&
      latestRow.data.sid === s.id &&
      s.status === "open"
    ) {
      return { ...latest, url: payCheckoutUrl(s.url) };
    }
  }
  throw payRetry();
}
// Called after booking cancellation has committed, including retries. Safe to call
// again after Stripe outages. Paid deposits are flagged for organizer refund review.
export async function closeDepositForCancellation(
  store,
  env,
  booking,
  options = {},
) {
  if (!booking || booking.status !== "cancelled" || !payHex64.test(booking.id))
    return;
  const ctx = payContext(env, options);
  for (let retry = 0; retry < 8; retry++) {
    const row = await store.get("deposit:" + booking.id),
      dep = row?.data;
    if (!dep) return;
    if (!dep.cancelledAt) {
      await paySave(
        store,
        booking.id,
        row,
        { ...dep, cancelledAt: ctx.now },
        ctx.now,
      );
      continue;
    }
    if (["expired", "paid", "review"].includes(dep.state)) return;
    if (!dep.sid && ctx.now - dep.began >= 23 * 3600) {
      if (
        await paySave(
          store,
          booking.id,
          row,
          { ...dep, state: "review" },
          ctx.now,
        )
      )
        return;
      continue;
    }
    let s = await payRemote(ctx, booking.id, dep);
    if (!payMatches(s, dep, booking.id) || (dep.sid && dep.sid !== s.id))
      throw payRetry();
    if (s.status === "open") {
      try {
        s = await payStripe(ctx, "/" + s.id + "/expire", new URLSearchParams());
      } catch {
        // A card charge or another cancellation may win between read and expiry.
        s = await payStripe(ctx, "/" + s.id);
        if (s.status === "open") throw payRetry();
      }
    }
    if (await payApplySession(store, ctx, booking.id, row, s)) return;
  }
  throw payRetry();
}
// The existing scheduled calendar dispatcher can call this once per run. The
// durable work item is created by the local cancellation marker before Stripe I/O.
export async function retryDepositCancellations(store, env, options = {}) {
  const ctx = payContext(env, options);
  if (!ctx.configured) return { checked: 0, deferred: 0 };
  const due = await store.range("deposit-close", 0, ctx.now + 1, 4);
  const results = await Promise.allSettled(
    due.map(async (row) => {
      const id = row.key.slice("deposit:".length);
      // Move attempts to the back of the queue, so one failing account cannot stall later rows.
      if (!(await paySave(store, id, row, row.data, ctx.now))) return;
      await closeDepositForCancellation(
        store,
        env,
        { id, status: "cancelled" },
        ctx,
      );
    }),
  );
  return {
    checked: due.length,
    deferred: results.filter((item) => item.status === "rejected").length,
  };
}
async function payVerify(bytes, header, secret, now) {
  if (!secret || !header || header.length > 1500) return false;
  const pieces = header.split(",").map((part) => part.trim().split("="));
  const times = pieces.filter(([k]) => k === "t");
  if (times.length !== 1 || !/^\d{1,12}$/.test(times[0][1])) return false;
  const stamp = times[0][1];
  if (Math.abs(Number(stamp) - now) > 300) return false;
  const prefix = payEncoder.encode(stamp + "."),
    message = new Uint8Array(prefix.length + bytes.length);
  message.set(prefix);
  message.set(bytes, prefix.length);
  const key = await crypto.subtle.importKey(
    "raw",
    payEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  for (const [name, value] of pieces) {
    if (name !== "v1" || !payHex64.test(value || "")) continue;
    const sig = Uint8Array.from(value.match(/../g), (pair) =>
      Number.parseInt(pair, 16),
    );
    if (await crypto.subtle.verify("HMAC", key, sig, message)) return true;
  }
  return false;
}
async function payWebhook(req, store, ctx) {
  if (!ctx.configured) throw new PayError(503, "Deposits are not configured.");
  const bytes = await payBody(req, 256 * 1024);
  if (
    !(await payVerify(
      bytes,
      req.headers.get("Stripe-Signature"),
      ctx.env.STRIPE_WEBHOOK_SECRET,
      ctx.now,
    ))
  ) {
    throw new PayError(400, "Invalid webhook signature.");
  }
  const event = payJson(bytes);
  if (!payWebhookTypes.has(event?.type)) return { received: true };
  const s = event.data?.object,
    id = s?.metadata?.booking_id;
  if (!payHex64.test(id || "")) return { received: true };
  for (let retry = 0; retry < 8; retry++) {
    const row = await store.get("deposit:" + id),
      dep = row?.data;
    if (
      !dep ||
      !payMatches(s, dep, id) ||
      dep.mode !== ctx.mode ||
      (dep.sid && s.id !== dep.sid)
    )
      return { received: true };
    if (dep.state === "paid") return { received: true };
    // Match server-generated attempt metadata, then retrieve independently from Stripe.
    // This also recovers a checkout whose successful creation response was lost.
    const real = await payStripe(ctx, "/" + s.id);
    if (real.id !== s.id || !payMatches(real, dep, id)) throw payRetry();
    if (await payApplySession(store, ctx, id, row, real)) {
      const b = (await store.get("b:" + id))?.data;
      if (b?.status === "cancelled")
        await closeDepositForCancellation(store, ctx.env, b, ctx);
      return { received: true };
    }
  }
  throw payRetry();
}
export async function handlePayment(req, env, store, options = {}) {
  try {
    if (req.method !== "POST") return payReply({ error: "Use POST." }, 405);
    const action = new URL(req.url).pathname.split("/").pop(),
      ctx = payContext(env, options);
    if (action === "webhook")
      return payReply(await payWebhook(req, store, ctx));
    if (!["checkout", "status"].includes(action))
      return payReply({ error: "Unknown payment action." }, 404);
    const body = payJson(await payBody(req, 4096));
    return payReply(await payGuest(store, ctx, body?.key, action));
  } catch (err) {
    const safe = err instanceof PayError ? err : payRetry();
    return payReply({ error: safe.message }, safe.status);
  }
}
