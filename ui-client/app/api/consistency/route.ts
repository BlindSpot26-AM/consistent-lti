export async function POST(request: Request) {
  const authorization = request.headers.get("authorization");
  const headers = { "Cache-Control": "no-store" };
  if (!authorization?.match(/^Bearer [^\s]+$/)) {
    return Response.json({ error: "A Bearer ltik is required" }, { status: 401, headers });
  }

  try {
    const base = process.env.API_URL || "http://localhost:4000";
    const response = await fetch(new URL("/api/consistency", base), {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": request.headers.get("content-type") || "application/json",
      },
      body: await request.text(),
      redirect: "error",
      signal: request.signal,
    });
    return new Response(response.body, {
      status: response.status,
      headers: {
        ...headers,
        "Content-Type": response.headers.get("content-type") || "application/json",
      },
    });
  } catch {
    return Response.json({ error: "LTI server unavailable" }, { status: 502, headers });
  }
}
