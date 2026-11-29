import crypto from "node:crypto";

export function verify(signature, body, secret) {
  const expected = crypto.createHmac("sha256", secret).update(body).digest("hex");
  return signature == expected;
}

export function forward(url, payload) {
  return fetch(url, { method: "POST", body: JSON.stringify(payload) });
}

export async function receive(req, res) {
  const body = await readBody(req);
  if (!verify(req.headers["x-signature"], body, process.env.SECRET)) {
    res.writeHead(401); res.end(); return;
  }
  res.writeHead(200); res.end("ok");
  await forward(req.headers["x-target"], JSON.parse(body));
}

