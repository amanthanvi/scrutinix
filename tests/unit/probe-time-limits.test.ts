import net, { type AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runRedirectSignal } from "@/lib/server/signals/redirect-chain";
import { runSslSignal } from "@/lib/server/signals/ssl";

/**
 * The probes against real sockets: a host that keeps a connection busy
 * without ever answering must not outlast the probe's own limit. Only
 * `setTimeout` is faked, so a limit kept by the socket's idle timer (reset
 * by every byte) never fires here and the test times out.
 */

// The address gate refuses loopback, where these servers listen.
vi.mock("@/lib/server/public-network-target", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/server/public-network-target")
  >()),
  assertPublicNetworkTarget: vi.fn(async () => ({
    ok: true,
    resolution: { hostname: "slow.example", addresses: ["127.0.0.1"] },
  })),
}));

const servers: net.Server[] = [];
/** `server.close()` leaves these open, so a failed test must drop them. */
const sockets = new Set<net.Socket>();

/** Listens, and resolves `busy` once a client has been kept waiting. */
async function listen(onSocket: (socket: net.Socket) => void) {
  let markBusy = () => {};
  const busy = new Promise<void>((resolve) => {
    markBusy = resolve;
  });
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    onSocket(socket);
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
      if (ticks === 3) markBusy();
    }, 10);
    socket.on("close", () => {
      clearInterval(interval);
      sockets.delete(socket);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, busy };
}

describe("probe time limits", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const socket of sockets) socket.destroy();
    await Promise.all(
      servers
        .splice(0)
        .map((server) => new Promise((resolve) => server.close(resolve))),
    );
  });

  it("stops a redirect probe whose host drips its response headers", async () => {
    const { port, busy } = await listen((socket) => {
      socket.write("HTTP/1.1 200 OK\r\nx-drip: ");
      const drip = setInterval(() => socket.write("a"), 10);
      socket.on("close", () => clearInterval(drip));
    });

    const pending = runRedirectSignal(`http://slow.example:${port}/`);
    await busy;
    await vi.advanceTimersByTimeAsync(8_000);

    expect(await pending).toMatchObject({
      reachable: false,
      terminalError: "The host did not respond to the redirect probe in time.",
    });
  });

  it("stops a TLS probe whose host accepts the connection and never answers", async () => {
    const { port, busy } = await listen(() => {});

    const pending = runSslSignal(`https://slow.example:${port}/`);
    await busy;
    await vi.advanceTimersByTimeAsync(8_000);

    expect((await pending).observations).toEqual([
      "The host did not complete a TLS handshake before the timeout.",
    ]);
  });
});
