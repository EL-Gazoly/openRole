export async function POST(req: Request) {
  const m = await req.json().catch(() => null);
  if (!m || typeof m.name !== 'string') return new Response(null, { status: 400 });
  console.log(JSON.stringify({ vitals: m }));
  return new Response(null, { status: 204 });
}
