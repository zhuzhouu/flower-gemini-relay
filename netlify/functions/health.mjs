const headers = {
  "Access-Control-Allow-Origin": "*",
  "Content-Type": "application/json; charset=utf-8",
};

export default async () => {
  return new Response(
    JSON.stringify({
      ok: true,
      service: "flower-gemini-relay",
      time: new Date().toISOString(),
    }),
    { headers },
  );
};

export const config = {
  path: "/api/health",
};
