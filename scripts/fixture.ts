import { createServer } from "node:http";
const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ name: "SentinelForge local fixture", status: "ok" }),
  );
});
server.listen(3080, "127.0.0.1", () =>
  console.log("Local fixture listening at http://127.0.0.1:3080"),
);
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => server.close());
