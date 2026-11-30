import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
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

/**
 * Production asynchronous Tauri 2 IPC transport.
 * All native Tauri APIs are encapsulated here so the rest of the application
 * communicates solely through the async `RpcTransport` abstraction.
 */
export function createTauriRpcTransport(): RpcTransport {
  return {
    kind: "tauri",

    async invoke<K extends RpcCommandName>(
      command: K,
      params?: RpcCommandParams<K>,
    ): Promise<RpcCommandResult<K>> {
      try {
        return await invoke<RpcCommandResult<K>>(
          command,
          (params ?? {}) as Record<string, unknown>,
        );
      } catch (error) {
        console.error(`Tauri RPC command "${command}" failed`, error);
        throw error;
      }
    },

    async stream<K extends RpcStreamCommandName>(
      command: K,
      params: RpcStreamCommandParams<K>,
      onEvent: RpcStreamCallback,
    ): Promise<void> {
      const channel = new Channel<unknown>();
      channel.onmessage = (payload) => {
        onEvent(...(Array.isArray(payload) ? payload : [payload]));
      };
      try {
        await invoke(command, {
          ...(params as Record<string, unknown>),
          onEvent: channel,
        });
      } catch (error) {
        console.error(`Tauri RPC stream "${command}" failed`, error);
        throw error;
      }
    },

    async listen<K extends RpcEventName>(
      event: K,
      handler: (payload: RpcEventMap[K]) => void,
    ): Promise<() => void> {
      return await listen<RpcEventMap[K]>(event, (received) => {
        handler(received.payload);
      });
    },

    async openDialog(
      options?: DialogOpenOptions,
    ): Promise<string | string[] | null> {
      const selected = await open(options);
      return selected ?? null;
    },

    async saveDialog(options?: DialogSaveOptions): Promise<string | null> {
      const selected = await save(options);
      return selected ?? null;
    },

    async httpFetch(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      return await tauriFetch(input, init);
    },

    window: {
      async setZoom(scale: number): Promise<void> {
        await getCurrentWebview().setZoom(scale);
      },

      async isMaximized(): Promise<boolean> {
        return await getCurrentWindow().isMaximized();
      },

      async onResized(handler: () => void): Promise<() => void> {
        return await getCurrentWindow().onResized(() => {
          handler();
        });
      },

      async startResizeDragging(direction: ResizeDirection): Promise<void> {
        await getCurrentWindow().startResizeDragging(direction);
      },

      async onDragDrop(
        handler: (event: DragDropEventPayload) => void,
      ): Promise<() => void> {
        return await getCurrentWindow().onDragDropEvent((event) => {
          handler(event.payload as DragDropEventPayload);
        });
      },
    },
  };
}
