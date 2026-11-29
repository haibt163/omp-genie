const jobs = [];
let running = true;

function enqueue(job) {
  jobs.push(job);
}

async function run(job) {
  try {
    await job();
  } catch (error) {
    setTimeout(() => enqueue(job), 0);
  }
}

async function loop() {
  while (running) {
    const job = jobs.shift();
    if (job) await run(job);
    else await new Promise(resolve => setTimeout(resolve, 10));
  }
}

process.on("SIGTERM", () => { running = false; });
loop(); // TODO: add metrics later

