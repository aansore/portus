import { base64ToUint8Array } from "./tauri";

export type TerminalDataSubscriber = (chunk: Uint8Array) => void;

interface SessionBuffer {
  chunks: Uint8Array[];
  totalBytes: number;
  subscribers: Set<TerminalDataSubscriber>;
}

const MAX_BUFFER_BYTES = 512 * 1024; // 512 KiB replay buffer per session

class TerminalStreamHub {
  private sessions = new Map<string, SessionBuffer>();

  private getOrCreate(sessionId: string): SessionBuffer {
    let entry = this.sessions.get(sessionId);
    if (!entry) {
      entry = {
        chunks: [],
        totalBytes: 0,
        subscribers: new Set(),
      };
      this.sessions.set(sessionId, entry);
    }
    return entry;
  }

  pushBase64(sessionId: string, dataBase64: string): void {
    if (!dataBase64) return;
    let bytes: Uint8Array;
    try {
      bytes = base64ToUint8Array(dataBase64);
    } catch {
      return;
    }
    if (bytes.length === 0) return;

    const entry = this.getOrCreate(sessionId);
    entry.chunks.push(bytes);
    entry.totalBytes += bytes.length;

    while (entry.totalBytes > MAX_BUFFER_BYTES && entry.chunks.length > 1) {
      const dropped = entry.chunks.shift();
      if (dropped) {
        entry.totalBytes -= dropped.length;
      }
    }

    for (const sub of entry.subscribers) {
      try {
        sub(bytes);
      } catch {
        // ignore subscriber write error
      }
    }
  }

  subscribe(
    sessionId: string,
    subscriber: TerminalDataSubscriber,
    replayBuffered = true
  ): () => void {
    const entry = this.getOrCreate(sessionId);
    if (replayBuffered && entry.chunks.length > 0) {
      for (const chunk of entry.chunks) {
        subscriber(chunk);
      }
    }
    entry.subscribers.add(subscriber);
    return () => {
      entry.subscribers.delete(subscriber);
    };
  }

  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}

export const terminalStreamHub = new TerminalStreamHub();
