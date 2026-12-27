<?php
$dbPath = '/preload/www/demo.sqlite';
$db = new SQLite3($dbPath);
$db->busyTimeout(2000);
$error = '';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $note = trim((string) ($_POST['note'] ?? ''));
    if ($note === '') {
        $error = 'Write a note before saving.';
    } elseif (strlen($note) > 500) {
        $error = 'Notes are limited to 500 characters.';
    } else {
        $statement = $db->prepare('INSERT INTO notes (body) VALUES (:body)');
        $statement->bindValue(':body', $note, SQLITE3_TEXT);
        $statement->execute();
        $statement->close();
        header('Location: index.php', true, 303);
        exit;
    }
}

$notes = [];
$result = $db->query('SELECT id, body, created_at FROM notes ORDER BY id DESC');
while ($row = $result->fetchArray(SQLITE3_ASSOC)) {
    $notes[] = $row;
}
$db->close();

function h(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES, 'UTF-8');
}
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>PHP-WASM SQLite Notes</title>
  <link rel="icon" href="data:,">
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: #0b1118; color: #e6eef6; font: 15px/1.55 system-ui, sans-serif; }
    main { width: min(640px, 100%); margin: 0 auto; padding: 40px 20px 60px; }
    h1 { margin: 0 0 6px; font-size: 26px; letter-spacing: -0.02em; }
    .lead { margin: 0 0 24px; color: #93a7b9; font-size: 13px; }
    form { display: grid; gap: 8px; margin-bottom: 22px; padding: 14px; border: 1px solid #243444; border-radius: 12px; background: #121b24; }
    textarea { width: 100%; min-height: 76px; resize: vertical; padding: 10px; border: 1px solid #33475b; border-radius: 8px; background: #0e151d; color: inherit; font: inherit; }
    button { width: fit-content; padding: 8px 14px; border: 0; border-radius: 8px; background: #3b82f6; color: #fff; font: 600 13px/1 system-ui, sans-serif; cursor: pointer; }
    button:hover { background: #2563eb; }
    .error { margin: 0; color: #fca5a5; font-size: 12px; }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
    li { padding: 12px 14px; border: 1px solid #243444; border-radius: 10px; background: #121b24; }
    .note { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    .meta { margin-top: 6px; color: #6f8598; font: 11px/1.3 ui-monospace, monospace; }
  </style>
</head>
<body>
<main>
  <h1>SQLite Notes</h1>
  <p class="lead">Served by PHP 8.4 WebAssembly and SQLite in your browser. Data is stored locally in this browser profile.</p>
  <form method="post">
    <textarea name="note" maxlength="500" placeholder="Write a note…" required></textarea>
    <?php if ($error !== ''): ?><p class="error"><?= h($error) ?></p><?php endif; ?>
    <button type="submit">Add note</button>
  </form>
  <ul>
    <?php foreach ($notes as $note): ?>
      <li>
        <p class="note"><?= h($note['body']) ?></p>
        <div class="meta">#<?= h((string) $note['id']) ?> · <?= h($note['created_at']) ?> UTC</div>
      </li>
    <?php endforeach; ?>
  </ul>
</main>
<script src="demo-shim.js?v=1" defer></script>
</body>
</html>
