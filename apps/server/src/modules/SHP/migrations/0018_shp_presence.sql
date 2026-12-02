-- How long each visit lasts (the owner's request, Dec 2026: "see and read the behavior of the visitor"). While a website
-- page is open and in view, the visitor's browser says "still here" every half minute, so a visitor who only reads (no
-- click) is seen too. One row a visit, under the same random ids as shp_events: no name, address, cookie or IP; the kind of
-- device and Cloudflare's city guess only. Read by Website shop > Visitors (shp.view).
CREATE TABLE shp_presence (
  session  TEXT PRIMARY KEY,
  visitor  TEXT NOT NULL,
  day      TEXT NOT NULL,
  first_at TEXT NOT NULL,
  last_at  TEXT NOT NULL,
  page     TEXT,
  device   TEXT NOT NULL CHECK (device IN ('phone', 'tablet', 'computer')),
  city     TEXT,
  beats    INTEGER NOT NULL CHECK (beats >= 1)
) STRICT;
CREATE INDEX shp_presence_last ON shp_presence(last_at);
CREATE INDEX shp_presence_day ON shp_presence(day);
CREATE INDEX shp_events_session ON shp_events(session, id);
