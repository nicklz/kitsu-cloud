CREATE TABLE marks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  mark TEXT NOT NULL,
  action TEXT NOT NULL,
  drawing TEXT,
  owner TEXT NOT NULL,
  client TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE(day, mark, action)
);
--> statement-breakpoint
CREATE INDEX marks_by_day ON marks(day, seq);
--> statement-breakpoint
CREATE INDEX marks_by_client ON marks(client, created);
--> statement-breakpoint
CREATE TABLE samples (
  taken INTEGER PRIMARY KEY,
  snapshot TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE reports (
  day TEXT PRIMARY KEY,
  report TEXT NOT NULL
);
