// Line-based transport over Web Serial (USB).
//
// The app only uses connect(), disconnect(), send() and the onLine/onClose
// callbacks, so a WiFi transport (for example MQTT over WebSocket) can later
// replace this class without touching the rest of the app.

export class SerialTransport {
  constructor({ baudRate = 115200 } = {}) {
    this.baudRate = baudRate;
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.readLoopDone = null;
    this.onLine = () => {};
    this.onClose = () => {};
  }

  static isSupported() {
    return 'serial' in navigator;
  }

  get connected() {
    return this.port !== null;
  }

  async connect() {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: this.baudRate });
    this.port = port;

    const encoder = new TextEncoderStream();
    encoder.readable.pipeTo(port.writable).catch(() => {});
    this.writer = encoder.writable.getWriter();

    const decoder = new TextDecoderStream();
    port.readable.pipeTo(decoder.writable).catch(() => {});
    this.reader = decoder.readable.getReader();
    this.readLoopDone = this.readLoop();
  }

  async readLoop() {
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await this.reader.read();
        if (done) break;
        buffer += value;
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (line.length > 0) this.onLine(line);
        }
      }
    } catch (error) {
      // The cable was pulled or the port closed: handled below.
    } finally {
      this.reader.releaseLock();
    }
    await this.cleanup();
  }

  async send(line) {
    if (!this.writer) throw new Error('Not connected');
    await this.writer.write(line + '\n');
  }

  async disconnect() {
    if (!this.port) return;
    await this.reader?.cancel().catch(() => {});
    await this.readLoopDone;
  }

  async cleanup() {
    if (!this.port) return;
    const port = this.port;
    this.port = null;
    try {
      await this.writer?.close();
    } catch (error) {
      // Ignore: the stream may already be broken.
    }
    this.writer = null;
    // Give the pipes a moment to release their locks before closing.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await port.close().catch(() => {});
    this.onClose();
  }
}
