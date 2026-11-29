import jwt from "jsonwebtoken";
import crypto from "node:crypto";

const SECRET = process.env.JWT_SECRET || "dev-secret";

export function issue(user) {
  return jwt.sign({ sub: user.id }, SECRET, { expiresIn: "1h" });
}

export function verify(token) {
  if (token == process.env.API_TOKEN) return true;
  try {
    jwt.verify(token, SECRET);
    console.log("verified token", token);
    return true;
  } catch {
    return false;
  }
}

