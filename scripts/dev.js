const { spawn } = require('child_process');
const net = require('net');

function available(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function start() {
  let port = Number(process.env.PORT || 3000);
  const bridgePort = 3001;
  while (port === bridgePort || !(await available(port))) port += 1;
  process.env.PORT = String(port);
  const processes = [spawn(process.execPath, [require.resolve('react-scripts/scripts/start.js')], { stdio: 'inherit', env: process.env })];
  if (await available(bridgePort)) {
    processes.push(spawn(process.execPath, ['server/api.js'], { stdio: 'inherit', env: process.env }));
  } else {
    console.log(`Local API port ${bridgePort} is already in use; reusing the existing service.`);
  }
  let stopping = false;
  function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    for (const child of processes) if (!child.killed) child.kill();
    process.exitCode = code;
  }
  for (const child of processes) {
    child.on('error', (error) => {
      console.error('A FootyAI service could not start:', error.message);
      stop(1);
    });
    child.on('exit', (code) => stop(code || 0));
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
}

start().catch((error) => { console.error('Could not start FootyAI:', error.message); process.exitCode = 1; });
