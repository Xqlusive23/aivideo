// Zoom Video SDK custom VideoProcessor worker — replaces camera frames with
// InspireTech live character frames (VideoFrame / ImageBitmap sent via MessagePort).
// Runs inside Zoom SDK's dedicated Web Worker (VideoProcessor & registerProcessor globals).

class InspireTechCharacterProcessor extends VideoProcessor {
  constructor(port, options) {
    super(port, options);
    this.port = port;
    this.latestFrame = null;
    this.ctx = null;
    port.addEventListener("message", (e) => {
      const d = e.data || {};
      if (d.cmd === "character_frame") {
        const incoming = d.frame || d.bitmap || null;
        if (!incoming) return;
        if (this.latestFrame && this.latestFrame !== incoming) {
          try { this.latestFrame.close(); } catch {}
        }
        this.latestFrame = incoming;
      }
    });
  }

  onInit() {
    const canvas = this.getOutput();
    if (canvas) this.ctx = canvas.getContext("2d");
  }

  onUninit() {
    if (this.latestFrame) {
      try { this.latestFrame.close(); } catch {}
      this.latestFrame = null;
    }
    this.ctx = null;
  }

  processFrame(input, output) {
    const ctx = this.ctx || (output ? output.getContext("2d") : null);
    if (!ctx || !output) return true;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, output.width, output.height);
    const frame = this.latestFrame;
    if (frame) {
      const fw = frame.displayWidth || frame.width || frame.codedWidth || 0;
      const fh = frame.displayHeight || frame.height || frame.codedHeight || 0;
      if (fw > 0 && fh > 0) {
        const scale = Math.min(output.width / fw, output.height / fh);
        const dw = Math.round(fw * scale);
        const dh = Math.round(fh * scale);
        const dx = Math.round((output.width - dw) / 2);
        const dy = Math.round((output.height - dh) / 2);
        try { ctx.drawImage(frame, dx, dy, dw, dh); } catch {}
      }
    }
    return true;
  }
}

registerProcessor("inspiretech-character", InspireTechCharacterProcessor);
