import { createMockRpcTransport } from "./mockTransport";
import { createTauriRpcTransport } from "./tauriTransport";
import type { RpcTransport } from "./types";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ !==
      "undefined"
  );
}

let activeTransport: RpcTransport | null = null;

function resolveDefaultTransport(): RpcTransport {
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    if (params.get("rpc") === "mock") {
      return createMockRpcTransport();
    }
  }
  return isTauriRuntime()
    ? createTauriRpcTransport()
    : createMockRpcTransport();
}

export function getRpcTransport(): RpcTransport {
  if (!activeTransport) {
    activeTransport = resolveDefaultTransport();
  }
  return activeTransport;
}

export function setRpcTransport(transport: RpcTransport): void {
  activeTransport = transport;
}

export function resetRpcTransport(): void {
  activeTransport = null;
}
