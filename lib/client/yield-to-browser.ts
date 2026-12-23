/** Give pending input and rendering a turn during large history operations. */
export function yieldToBrowser() {
  const { scheduler } = globalThis as {
    scheduler?: { yield?: () => Promise<void> };
  };
  if (scheduler?.yield) return scheduler.yield();
  // Nested timers can add several milliseconds per group in long exports.
  return new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
