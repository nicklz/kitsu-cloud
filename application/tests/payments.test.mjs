import test from "node:test";
import assert from "node:assert/strict";
import {createHash, createHmac} from "node:crypto";
import {closeDepositForCancellation, depositCancellationOp, handlePayment, retryDepositCancellations} from "../server/payments.mjs";
const token = "d".repeat(64), id = createHash("sha256").update("booking:" + token).digest("hex");
const start = 1924930800;
function fixture() {
  const rows = new Map(), sessions = new Map(), dedup = new Map();
  const env = {STRIPE_SECRET_KEY:"sk_test_fixture", STRIPE_WEBHOOK_SECRET:"whsec_fixture", PUBLIC_URL:"https://studio.example"};
  const setBooking = (overrides = {}) => {
    const key = "b:" + id, prev = rows.get(key);
    rows.set(key,{key,version:(prev?.version ?? 0)+1,data:{
      id, token, revision:1, serviceTitle:"Butterfly portrait", depositCents:1250, start:start + 259200,
      status:"booked", ...prev?.data,...overrides,
    }});
    return rows.get(key).data;
  };
  setBooking();
  const store = {
    async get(k) { return structuredClone(rows.get(k) || null); },
    async range(kind, from, to, limit) {
      return Array.from(rows.values()).filter(row => row.kind === kind && from <= row.stamp && row.stamp < to).slice(0,limit);
    },
    async commit(ops) {
      if (ops.some(op => (rows.get(op.key)?.version ?? 0) !== op.version)) return false;
      for (const {key,version,put} of ops) if (put) rows.set(key,{key,version:version+1,...structuredClone(put)});
      return true;
    },
  };
  let seq = 0, tries = 0, loseResponse = false, down = false;
  const fetcher = async (target, opts) => {
    assert.equal(new URL(target).origin,"https://api.stripe.com");
    assert.equal(opts.headers.Authorization,"Bearer " + env.STRIPE_SECRET_KEY);
    const suffix = new URL(target).pathname.replace("/v1/checkout/sessions","");
    if (down) return Response.json({}, {status:503});
    if (opts.method === "POST" && !suffix) {
      const values = new URLSearchParams(opts.body), ik = opts.headers["Idempotency-Key"];
      assert.ok(!opts.body.includes(token));
      assert.equal(values.get("line_items[0][price_data][currency]"),"usd");
      assert.equal(values.get("payment_method_types[0]"),"card");
      assert.ok(values.get("success_url").startsWith("https://studio.example/reservations?deposit=return"));
      tries++;
      let sid = dedup.get(ik)?.sid;
      if (sid) assert.equal(opts.body,dedup.get(ik).body);
      else {
        sid = "cs_test_fixture" + (++seq);
        dedup.set(ik,{sid,body:opts.body});
        sessions.set(sid, {
          id:sid,object:"checkout.session",mode:"payment",status:"open",payment_status:"unpaid",
          currency:"usd",amount_total:Number(values.get("line_items[0][price_data][unit_amount]")),
          url:"https://checkout.stripe.com/c/pay/" + sid, livemode:false,
          client_reference_id:values.get("client_reference_id"),
          metadata:Object.fromEntries(["booking_id","deposit_attempt","booking_revision"].map(k => [k,values.get("metadata["+k+"]")])),
        });
      }
      if (loseResponse) {loseResponse = false; throw Error("lost response");}
      return Response.json(sessions.get(sid));
    }
    const [, sid, op] = suffix.split("/"), s = sessions.get(sid);
    if (!s) return Response.json({}, {status:404});
    if (op === "expire") {
      if (s.status !== "open") return Response.json({}, {status:400});
      s.status = "expired";
    }
    return Response.json(s);
  };
  let now = start;
  const handle = async (name, body, sig) => {
    const request = new Request("https://studio.example/api/calendar/payments/" + name, {
      method:"POST",headers:{"Content-Type":"application/json",...(sig ? {"Stripe-Signature":sig} : {})},body,
    });
    const r = await handlePayment(request,env,store,{now, fetcher});
    return {status:r.status,data:await r.json()};
  };
  const guest = (action, key = token) => handle(action, JSON.stringify({key}));
  const hook = async (s, {type="checkout.session.completed",stamp=now,secret=env.STRIPE_WEBHOOK_SECRET} = {}) => {
    const body = JSON.stringify({type, data:{object:s}});
    const mac = createHmac("sha256",secret).update(stamp + "." + body).digest("hex");
    return handle("webhook",body,"t=" + stamp + ",v1=" + mac);
  };
  const pay = s => Object.assign(s, {status:"complete",payment_status:"paid",payment_intent:"pi_example"});
  const cancel = async () => {
    const booking = setBooking({status:"cancelled",revision:8});
    return closeDepositForCancellation(store,env,booking,{now,fetcher});
  };
  return {env,rows,sessions,store,fetcher,guest,hook,setBooking,cancel,pay,get tries(){return tries;},
    first:() => sessions.values().next().value, get now(){return now;},
    tick:seconds => {now += seconds;}, lose:() => {loseResponse = true;}, outage:value => {down = value;},
  };
}
test("private access, opt-in configuration, immutable server-side price and a shared session across concurrent attempts and rescheduling", async () => {
  const f = fixture();
  assert.equal((await f.guest("checkout","a".repeat(64))).status,404);
  f.setBooking({depositCents:0});
  assert.equal((await f.guest("status")).data.state,"none");
  assert.equal((await f.guest("checkout")).status,409);
  f.setBooking({depositCents:1250});
  delete f.env.STRIPE_WEBHOOK_SECRET;
  assert.equal((await f.guest("status")).data.state,"unavailable");
  f.env.STRIPE_WEBHOOK_SECRET = "whsec_fixture";
  const attempts = await Promise.all(Array.from({length:5}, () => f.guest("checkout")));
  assert.equal(new Set(attempts.map(x=>x.data.url)).size,1);
  assert.ok(attempts.every(x => x.status === 200 && x.data.url.startsWith("https://checkout.stripe.com/")));
  f.setBooking({revision:2,start:start+900000});
  assert.equal((await f.guest("checkout")).data.url,attempts[0].data.url);
  assert.equal(f.sessions.size,1);
  f.pay(f.first());
  assert.equal((await f.hook(f.first())).status,200);
  assert.equal((await f.hook(f.first())).status,200);
  f.setBooking({revision:3});
  assert.equal((await f.guest("checkout")).data.state,"paid");
  assert.equal(f.sessions.size,1);
});
test("signed webhooks verify timestamp, raw bytes, server metadata, account, amount and independently retrieved session", async () => {
  const f = fixture();
  await f.guest("checkout");
  const real = f.first(), payload = structuredClone(real);
  f.pay(payload);
  assert.equal((await f.hook(payload,{stamp:f.now-301})).status,400);
  assert.equal((await f.hook(payload,{stamp:f.now+301})).status,400);
  assert.equal((await f.hook(payload,{secret:"wrong"})).status,400);
  assert.equal((await f.hook(payload)).status,200);
  assert.equal(f.rows.get("deposit:"+id).data.state,"open"); // independent retrieval still says open.
  f.pay(real);
  for (const overrides of [{livemode:true},{currency:"eur"},{amount_total:5},{client_reference_id:"other"},{id:"cs_test_other"},{metadata:{...real.metadata,deposit_attempt:"wrong"}}]) {
    assert.equal((await f.hook({...real,...overrides})).status,200);
    assert.equal(f.rows.get("deposit:"+id).data.state,"open");
  }
  f.outage(true);
  assert.equal((await f.hook(real)).status,503);
  f.outage(false);
  assert.equal((await f.hook(real)).status,200);
  assert.equal(f.rows.get("deposit:"+id).data.state,"paid");
  await f.hook({...real,status:"expired",payment_status:"unpaid"}, {type:"checkout.session.expired"});
  assert.equal((await f.guest("status")).data.state,"paid");
});
test("lost create response retries safely, and a verified matching webhook can recover it", async () => {
  const f = fixture(); f.lose();
  assert.equal((await f.guest("checkout")).status,503);
  f.tick(100);
  assert.equal((await f.guest("checkout")).status,200);
  assert.equal(f.sessions.size,1);
  assert.equal(f.tries,2);
  const orphan = fixture(); orphan.lose();
  await orphan.guest("checkout");
  orphan.tick(24*3600 + 1);
  assert.equal((await orphan.guest("status")).data.state,"review");
  assert.equal((await orphan.guest("checkout")).status,409);
  assert.equal(orphan.tries,1);
  orphan.pay(orphan.first());
  assert.equal((await orphan.hook(orphan.first())).status,200);
  assert.equal((await orphan.guest("status")).data.state,"paid");
});
test("a replacement is created only after Stripe confirms expiry; superseded events cannot overwrite it", async () => {
  const f = fixture();
  await f.guest("checkout");
  const old = f.first(); old.status = "expired";
  const next = await f.guest("checkout");
  assert.ok(next.data.url.endsWith("cs_test_fixture2"));
  await f.hook(old, {type:"checkout.session.expired"});
  assert.equal(f.rows.get("deposit:"+id).data.sid,"cs_test_fixture2");
  assert.equal(f.rows.get("deposit:"+id).data.state,"open");
});
test("cancellation expires an open session; a payment racing cancellation is never collected twice or automatically refunded", async () => {
  const f = fixture();
  await f.guest("checkout");
  f.outage(true);
  await assert.rejects(f.cancel);
  assert.ok(f.rows.get("deposit:"+id).data.cancelledAt);
  f.outage(false);
  await f.cancel(); await f.cancel();
  assert.equal(f.first().status,"expired");
  assert.equal((await f.guest("checkout")).status,409);
  assert.equal((await f.guest("status")).data.state,"cancelled");
  const raced = fixture();
  await raced.guest("checkout"); raced.pay(raced.first()); await raced.cancel();
  assert.equal((await raced.guest("status")).data.state,"refund_review");
  assert.equal((await raced.guest("checkout")).data.state,"refund_review");
  assert.equal(raced.rows.get("deposit:"+id).data.intent,"pi_example");
  assert.equal(raced.sessions.size,1);
});

test("scheduled reconciliation closes sessions after transient Stripe failures without a guest returning", async () => {
  const f = fixture();
  await f.guest("checkout");
  f.outage(true); await assert.rejects(f.cancel);
  f.tick(301);
  const retry = () => retryDepositCancellations(f.store,f.env,{now:f.now,fetcher:f.fetcher});
  assert.deepEqual(await retry(),{checked:1,deferred:1});
  assert.deepEqual(await retry(),{checked:0,deferred:0});
  f.outage(false); f.tick(301);
  assert.deepEqual(await retry(),{checked:1,deferred:0});
  assert.equal(f.first().status,"expired");
  assert.equal(f.rows.get("deposit:"+id).kind,"deposit");
});

test("calendar can atomically persist cancellation cleanup before a process exits", async () => {
  const f = fixture();
  const noCheckout = await depositCancellationOp(f.store,id,f.now);
  assert.deepEqual(noCheckout,{key:"deposit:"+id,version:0});
  await f.guest("checkout");
  assert.equal(await f.store.commit([noCheckout]),false);
  const b = await f.store.get("b:"+id), op = await depositCancellationOp(f.store,id,f.now);
  const bookingOp = {key:b.key,version:b.version,put:{kind:"booking",stamp:b.data.start,expires:0,
    data:{...b.data,status:"cancelled",revision:2}}};
  assert.equal(await f.store.commit([bookingOp,op]),true);
  f.tick(301);
  assert.deepEqual(await retryDepositCancellations(f.store,f.env,{now:f.now,fetcher:f.fetcher}),{checked:1,deferred:0});
  assert.equal(f.first().status,"expired");
});
