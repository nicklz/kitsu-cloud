CREATE TABLE calendar_items (
  k TEXT PRIMARY KEY, ver INTEGER NOT NULL, kind TEXT NOT NULL,
  stamp INTEGER NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX calendar_items_range ON calendar_items(kind,stamp);
--> statement-breakpoint
CREATE INDEX calendar_items_expiry ON calendar_items(expires);
--> statement-breakpoint
CREATE TABLE calendar_guard (v INTEGER CHECK (v = 1));

