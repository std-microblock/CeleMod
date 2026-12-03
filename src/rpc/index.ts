import {
  getRpcTransport,
  isTauriRuntime,
  resetRpcTransport,
  setRpcTransport,
} from "./transport";
import type {
  DialogOpenOptions,
  DialogSaveOptions,
  DragDropEventPayload,
  ResizeDirection,
  RpcCommandName,
  RpcCommandParams,
  RpcCommandResult,
  RpcEventMap,
  RpcEventName,
  RpcStreamCallback,
  RpcStreamCommandName,
  RpcStreamCommandParams,
  RpcTransport,
} from "./types";

export { createMockRpcTransport } from "./mockTransport";
export { createTauriRpcTransport } from "./tauriTransport";
export {
  getRpcTransport,
  isTauriRuntime,
  resetRpcTransport,
  setRpcTransport,
};
export type * from "./types";

type EmptyParamsKeys = {
  [K in RpcCommandName]: Record<string, never> extends RpcCommandParams<K>
    ? K
    : never;
}[RpcCommandName];

type NonEmptyParamsKeys = Exclude<RpcCommandName, EmptyParamsKeys>;

function invokeRpc<K extends EmptyParamsKeys>(
  command: K,
  params?: RpcCommandParams<K>,
): Promise<RpcCommandResult<K>>;
function invokeRpc<K extends NonEmptyParamsKeys>(
  command: K,
  params: RpcCommandParams<K>,
): Promise<RpcCommandResult<K>>;
function invokeRpc<K extends RpcCommandName>(
  command: K,
  params?: RpcCommandParams<K>,
): Promise<RpcCommandResult<K>> {
  return getRpcTransport().invoke(command, params);
}

/**
 * Primary async-only RPC client backed by the active `RpcTransport`
 * (Tauri async IPC inside the desktop/Android app, or Mock transport in
 * browser dev server / Vitest).
 */
export const rpc = {
  get kind(): RpcTransport["kind"] {
    return getRpcTransport().kind;
  },

  invoke: invokeRpc,

  stream<K extends RpcStreamCommandName>(
    command: K,
    params: RpcStreamCommandParams<K>,
    onEvent: RpcStreamCallback,
  ): Promise<void> {
    return getRpcTransport().stream(command, params, onEvent);
  },

  listen<K extends RpcEventName>(
    event: K,
    handler: (payload: RpcEventMap[K]) => void,
  ): Promise<() => void> {
    return getRpcTransport().listen(event, handler);
  },

  openDialog(options?: DialogOpenOptions): Promise<string | string[] | null> {
    return getRpcTransport().openDialog(options);
  },

  saveDialog(options?: DialogSaveOptions): Promise<string | null> {
    return getRpcTransport().saveDialog(options);
  },

  httpFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return getRpcTransport().httpFetch(input, init);
  },

  window: {
    setZoom(scale: number): Promise<void> {
      return getRpcTransport().window.setZoom(scale);
    },
    isMaximized(): Promise<boolean> {
      return getRpcTransport().window.isMaximized();
    },
    onResized(handler: () => void): Promise<() => void> {
      return getRpcTransport().window.onResized(handler);
    },
    startResizeDragging(direction: ResizeDirection): Promise<void> {
      return getRpcTransport().window.startResizeDragging(direction);
    },
    onDragDrop(
      handler: (event: DragDropEventPayload) => void,
    ): Promise<() => void> {
      return getRpcTransport().window.onDragDrop(handler);
    },
  },
};
