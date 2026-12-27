CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO notes (body) VALUES
  ('Welcome to plain PHP + SQLite running entirely in your browser.'),
  ('This page is rendered by PHP 8.4 WebAssembly inside a Service Worker.'),
  ('New notes are saved to IndexedDB-backed SQLite.');
