import { serve } from "@/lib/lab/engine";

/**
 * Stands in for a browser's Worker, with the lab's own worker code at the far end of a real message channel: that
 * copies and moves what is sent, as a browser does. It can also be told to misbehave.
 */
export class ChannelWorker {
  static made: ChannelWorker[] = [];
  /** How the ones made from now on behave. One that hangs has started, and is too busy to hear anything. */
  static mood: "works" | "hangs" | "never starts" | "does not load" = "works";
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  ended = false;
  /** The size of everything that was moved here instead of being copied. */
  readonly moved: number[] = [];
  private readonly mood = ChannelWorker.mood;
  private readonly port: MessagePort;

  constructor() {
    ChannelWorker.made.push(this);
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    port1.onmessage = (event) => this.onmessage?.(event);
    if (this.mood === "works" || this.mood === "hangs") serve(port2);
    if (this.mood === "does not load") queueMicrotask(() => this.onerror?.());
  }

  postMessage(message: unknown, moves: ArrayBuffer[]) {
    this.moved.push(...moves.map((buffer) => buffer.byteLength));
    if (this.mood === "works") this.port.postMessage(message, moves);
  }

  terminate() {
    this.ended = true;
    this.port.close();
  }
}
