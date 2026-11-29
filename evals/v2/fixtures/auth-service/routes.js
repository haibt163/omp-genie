import { verify } from "./server.js";

export function handler(req, res) {
  if (!verify(req.headers.authorization)) {
    res.writeHead(401);
    res.end("unauthorized");
    return;
  }
  res.end("ok");
}

