import {
  RDSDataClient,
  ExecuteStatementCommand,
  BeginTransactionCommand,
  CommitTransactionCommand,
  RollbackTransactionCommand,
} from "@aws-sdk/client-rds-data";
const client = new RDSDataClient({}),
  opts = () => ({
    resourceArn: process.env.CLUSTER_ARN,
    secretArn: process.env.DB_SECRET_ARN,
    database: "studio",
  });
function parameter(v, i) {
  const value =
    v === null
      ? { isNull: true }
      : typeof v === "number"
        ? { longValue: v }
        : typeof v === "boolean"
          ? { booleanValue: v }
          : { stringValue: String(v) };
  return { name: "p" + i, value };
}
function pg(sql) {
  let i = 0;
  let out = sql.replace(/\?/g, () => ":p" + i++);
  if (out.includes("INSERT OR IGNORE"))
    out = out.replace("INSERT OR IGNORE", "INSERT") + " ON CONFLICT DO NOTHING";
  return out;
}
function value(v) {
  return v.isNull
    ? null
    : (v.stringValue ?? v.longValue ?? v.doubleValue ?? v.booleanValue);
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function send(command) {
  for (let n = 0; ; n++) {
    try {
      return await client.send(command);
    } catch (e) {
      if (
        !["DatabaseResumingException", "DatabaseUnavailableException"].includes(
          e.name,
        ) ||
        n >= 4
      )
        throw e;
      await pause(900 * (n + 1));
    }
  }
}
async function execute(sql, args = [], transactionId) {
  const result = await send(
    new ExecuteStatementCommand({
      ...opts(),
      transactionId,
      sql: pg(sql),
      parameters: args.map(parameter),
      includeResultMetadata: true,
    }),
  );
  const columns = (result.columnMetadata || []).map((c) => c.label || c.name);
  return {
    results: (result.records || []).map((row) =>
      Object.fromEntries(columns.map((col, i) => [col, value(row[i])])),
    ),
    meta: { changes: result.numberOfRecordsUpdated || 0 },
  };
}
export function postgres() {
  const store = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) {
          args = values;
          return this;
        },
        run: (tx) => execute(sql, args, tx),
        all: () => execute(sql, args),
        first: async () => (await execute(sql, args)).results[0] || null,
      };
    },
    async batch(statements) {
      const tx = (await send(new BeginTransactionCommand(opts())))
        .transactionId;
      try {
        await execute(
          "SELECT 1 AS locked FROM pg_advisory_xact_lock(1819723)",
          [],
          tx,
        );
        const values = [];
        for (const stmt of statements) values.push(await stmt.run(tx));
        await client.send(
          new CommitTransactionCommand({ ...opts(), transactionId: tx }),
        );
        return values;
      } catch (e) {
        try {
          await client.send(
            new RollbackTransactionCommand({ ...opts(), transactionId: tx }),
          );
        } catch {}
        if (
          /calendar_guard.*check constraint|check constraint.*calendar_guard/i.test(
            e.message,
          )
        )
          throw Error("CHECK constraint failed");
        throw e;
      }
    },
  };
  return store;
}
