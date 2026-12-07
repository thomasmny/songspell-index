export function log(...message: unknown[]): void {
  console.error(`${Math.round(process.uptime())}s`, ...message);
}
