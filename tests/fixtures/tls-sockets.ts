import type tls from "node:tls";

import { vi } from "vitest";

/** A TLS socket that fails: with an error code, or with the error given. */
export function failingSocket(failure: string | Error) {
  const error =
    typeof failure === "string"
      ? Object.assign(new Error(failure), { code: failure })
      : failure;
  return () => {
    const socket = {
      once: vi.fn((event: string, handler: (error: Error) => void) => {
        if (event === "error") queueMicrotask(() => handler(error));
        return socket;
      }),
      destroy: vi.fn(),
      end: vi.fn(),
    };
    return socket as unknown as tls.TLSSocket;
  };
}

/** A TLS socket that completes the handshake and presents a certificate. */
export function certificateSocket({
  authorizationError,
  certificate = {},
  errorAfter,
}: {
  authorizationError?: string;
  certificate?: Record<string, unknown>;
  /** An error code the server's hang-up raises once the certificate is read. */
  errorAfter?: string;
} = {}) {
  return () => {
    const socket = {
      authorizationError,
      once: vi.fn((event: string, handler: (error?: Error) => void) => {
        if (event === "secureConnect") queueMicrotask(() => handler());
        if (event === "error" && errorAfter) {
          setTimeout(() =>
            handler(Object.assign(new Error(errorAfter), { code: errorAfter })),
          );
        }
        return socket;
      }),
      getPeerCertificate: () => ({
        valid_from: "Jan  1 00:00:00 2026 GMT",
        valid_to:
          authorizationError === "CERT_HAS_EXPIRED"
            ? "Jan  1 00:00:00 2026 GMT"
            : "Jan  1 00:00:00 2099 GMT",
        issuer: { CN: "Example CA" },
        subject: { CN: "example" },
        ...certificate,
      }),
      getProtocol: () => "TLSv1.3",
      end: vi.fn(),
      destroy: vi.fn(),
    };
    return socket as unknown as tls.TLSSocket;
  };
}
