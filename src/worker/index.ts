import { Hono } from "hono";

const app = new Hono<{ Bindings: Env }>().basePath("/api");

app.get("/health", async (c) => {
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM imports").first<{ n: number }>();
  return c.json({ ok: true, imports: row?.n ?? 0 });
});

export default app;
