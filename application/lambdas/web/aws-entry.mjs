import worker, { calendarSql, seedCalendar } from "./worker.mjs";
import { gatewayRequest, gatewayResponse } from "./aws-gateway.mjs";
import { postgres } from "./db.mjs";
import { readFileSync } from "node:fs";
import { SSMClient, GetParametersCommand } from "@aws-sdk/client-ssm";
import { LambdaClient, InvokeCommand } from "@aws-sdk/client-lambda";
const ssm = new SSMClient({}),
  lambda = new LambdaClient({}),
  db = postgres();
let config,
  lastLoad = 0;
async function environment() {
  if (config && Date.now() - lastLoad < 300000) return config;
  const prefix = process.env.PARAM_PREFIX + "/";
  const names = ["owner", "mailer", "cluster", "report","stripe-secret","stripe-webhook"];
  const r = await ssm.send(
    new GetParametersCommand({
      Names: names.map((n) => prefix + n),
      WithDecryption: true,
    }),
  );
  if (r.InvalidParameters?.length) throw Error("Missing studio configuration");
  const keys = Object.fromEntries(
    r.Parameters.map((p) => [p.Name.slice(prefix.length), p.Value]),
  );
  config = {
    DB: db,
    PUBLIC_URL:process.env.PUBLIC_URL,
    STRIPE_SECRET_KEY:keys["stripe-secret"],
    STRIPE_WEBHOOK_SECRET:keys["stripe-webhook"]==="unconfigured"?"":keys["stripe-webhook"],
    CALENDAR_ADMIN_TOKEN: keys.owner,
    CALENDAR_JOB_TOKEN: keys.mailer,
    CLUSTER_TOKEN: keys.cluster,
    REPORT_TOKEN: keys.report,
    CALENDAR_MAIL_ENABLED: process.env.MAIL_ENABLED === "true",
    async wakeMailer() {
      if (process.env.MAIL_ENABLED === "true")
        await lambda.send(
          new InvokeCommand({
            FunctionName: process.env.MAIL_FUNCTION,
            InvocationType: "Event",
            Payload: Buffer.from("{}"),
          }),
        );
    },
  };
  lastLoad = Date.now();
  return config;
}
export async function handler(event) {
  if (event.operation === "initialize" && !event.requestContext) {
    const sql = readFileSync(
      (process.env.LAMBDA_TASK_ROOT || ".") + "/schema.sql",
      "utf8",
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(sql.map((q) => db.prepare(q)));
    return await seedCalendar(calendarSql(db));
  }
  if (
    event.operation === "mail" &&
    !event.requestContext &&
    ["dispatch", "ack", "check"].includes(event.action)
  ) {
    const env = await environment(),
      r = await worker.fetch(
        new Request("https://studio.internal/api/calendar/" + event.action, {
          method: "POST",
          headers: {
            authorization: "Bearer " + env.CALENDAR_JOB_TOKEN,
            "content-type": "application/json",
          },
          body: JSON.stringify(event.payload || {}),
        }),
        env,
      );
    if (!r.ok) throw Error("Mail queue request failed");
    return r.json();
  }
  if (!event.requestContext?.http) throw Error("Unsupported invocation");
  const request = gatewayRequest(event, process.env.PUBLIC_URL);
  const env = new URL(request.url).pathname.startsWith("/api/") ? await environment() : { DB: db };
  return gatewayResponse(await worker.fetch(request, env));
}
