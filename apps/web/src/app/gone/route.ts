const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>This listing is no longer open | Openrole</title>
<meta name="robots" content="noindex, nofollow"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:system-ui;max-width:48rem;margin:2.5rem auto;padding:0 1rem">
<h1>This listing is no longer open</h1>
<p>The role was filled, closed or has expired.</p>
<p><a href="/">Browse open roles</a></p></body></html>`;

export function GET() {
  return new Response(body, { status: 410, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
