const MARKS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export const safe = (text) => String(text).replace(/[<>&"']/g, (c) => MARKS[c])

export const layout = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safe(title)} · Corner Shop</title>
<link rel="stylesheet" href="/shop.css">
</head>
<body>
<header>Corner Shop</header>
<main>
${body}
</main>
</body>
</html>`
