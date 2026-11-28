export function calendarSql(db) {
  const row = (item) =>
    item
      ? {
          key: item.k,
          version: item.ver,
          data: JSON.parse(item.payload),
          stamp: item.stamp,
          kind: item.kind,
          expires: item.expires,
        }
      : null;
  return {
    async get(key) {
      return row(
        await db
          .prepare("SELECT * FROM calendar_items WHERE k=?")
          .bind(key)
          .first(),
      );
    },
    async range(kind, from, to, max = 4500) {
      const entries = [];
      let after = null;
      while (entries.length < max) {
        const limit = Math.min(200, max - entries.length);
        const sql =
          "SELECT * FROM calendar_items WHERE kind=? AND stamp>=? AND stamp<?" +
          (after ? " AND (stamp>? OR (stamp=? AND k>?))" : "") +
          " ORDER BY stamp,k LIMIT ?";
        const args = [
          kind,
          from,
          to,
          ...(after ? [after.stamp, after.stamp, after.key] : []),
          limit,
        ];
        const page = (
          await db
            .prepare(sql)
            .bind(...args)
            .all()
        ).results.map(row);
        entries.push(...page);
        if (page.length < limit) break;
        after = page.at(-1);
      }
      return entries;
    },
    async commit(ops) {
      const queries = [];
      for (const op of ops) {
        queries.push(
          db
            .prepare(
              "INSERT INTO calendar_guard(v) SELECT 0 WHERE COALESCE((SELECT ver FROM calendar_items WHERE k=?),0)<>?",
            )
            .bind(op.key, op.version),
        );
        if (op.put) {
          const n = op.put;
          queries.push(
            db
              .prepare(
                "INSERT INTO calendar_items(k,ver,kind,stamp,expires,payload) VALUES(?,?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET ver=excluded.ver,kind=excluded.kind,stamp=excluded.stamp,expires=excluded.expires,payload=excluded.payload",
              )
              .bind(
                op.key,
                op.version + 1,
                n.kind,
                n.stamp,
                n.expires,
                JSON.stringify(n.data),
              ),
          );
        } else if (op.remove)
          queries.push(
            db.prepare("DELETE FROM calendar_items WHERE k=?").bind(op.key),
          );
      }
      try {
        await db.batch(queries);
        return true;
      } catch (e) {
        if (
          /CHECK constraint failed/i.test(String(e.cause?.message || e.message))
        )
          return false;
        throw e;
      }
    },
    async prune(now) {
      await db
        .prepare(
          "DELETE FROM calendar_items WHERE k IN (SELECT k FROM calendar_items WHERE expires>0 AND expires<? LIMIT 150)",
        )
        .bind(now)
        .run();
    },
  };
}
