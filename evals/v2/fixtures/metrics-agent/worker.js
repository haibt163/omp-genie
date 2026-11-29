import { observe } from "./agent.js";

export async function handle(queue) {
  for await (const job of queue) {
    const started = Date.now();
    await job();
    observe(job.route, 200, Date.now() - started);
  }
}

