// One WebSocket to a MosaicShell on this computer, before it has proved itself: JSON text, one message at a time, with a
// time limit on each answer. docs/pairing.md describes the messages.

export type TimerHandle = number | ReturnType<typeof setTimeout>;
export type LineDeps = {
  openSocket: (url: string, protocol: string) => WebSocket;
  setTimeout: (fn: () => void, ms?: number) => TimerHandle;
  clearTimeout: (id: TimerHandle | undefined) => void;
};
export type Message = Record<string, unknown>;

export const PORTS = [27316, 31954, 38461, 47616, 23719];
export const FIRST_ANSWER_MS = 2000;
export const ANSWER_MS = 5000;
const MAX_MESSAGE_CHARS = 4096;

export class Line {
  readonly socket: WebSocket;
  readonly #deps: LineDeps;
  #waiting: ((data: unknown) => void) | undefined;
  #arrived: unknown[] = [];
  #closed = false;

  constructor(deps: LineDeps, port: number) {
    this.#deps = deps;
    this.socket = deps.openSocket(
      `ws://127.0.0.1:${port}/grout/v1`,
      "grout.v1",
    );
    this.socket.binaryType = "arraybuffer";
    this.socket.onmessage = (event) => this.#deliver(event.data);
    this.socket.onclose = () => {
      this.#closed = true;
      this.#waiting?.(null);
    };
  }

  get closed(): boolean {
    return this.#closed;
  }

  #deliver(data: unknown): void {
    if (this.#waiting) this.#waiting(data);
    else this.#arrived.push(data);
  }

  /** Whatever arrives next, or null when the line closes or the time is up. */
  #next(ms: number): Promise<unknown> {
    if (this.#arrived.length > 0) return Promise.resolve(this.#arrived.shift());
    if (this.#closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = this.#deps.setTimeout(() => this.#waiting?.(null), ms);
      this.#waiting = (data) => {
        this.#waiting = undefined;
        this.#deps.clearTimeout(timer);
        resolve(data);
      };
    });
  }

  /** The next message, or null when there is none in time or it is not a message at all. */
  async answer(ms = ANSWER_MS): Promise<Message | null> {
    const data = await this.#next(ms);
    if (typeof data !== "string" || data.length > MAX_MESSAGE_CHARS)
      return null;
    try {
      const message: unknown = JSON.parse(data);
      return typeof message === "object" && message !== null
        ? (message as Message)
        : null;
    } catch {
      return null;
    }
  }

  send(message: Message): void {
    if (this.socket.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify(message));
  }

  /** Sends the first message once the socket is open and gives its answer. */
  async ask(message: Message): Promise<Message | null> {
    this.socket.onopen = () => this.send(message);
    return this.answer(FIRST_ANSWER_MS);
  }

  /** Hands the socket over to what follows the handshake, with anything that arrived already. */
  release(onData: (data: unknown) => void, onClose: () => void): void {
    this.socket.onmessage = (event) => onData(event.data);
    this.socket.onclose = onClose;
    for (const data of this.#arrived.splice(0)) onData(data);
    if (this.#closed) onClose();
  }

  close(): void {
    this.socket.close();
  }
}
