"""
virtualcam_feeder.py - receives raw RGBA video frames from Electron's main
process (main.js) over stdin, and pushes each one into:
  1) Unity Capture DirectShow virtual camera (Zoom/Telegram/Discord), when available
  2) a shared-memory mailbox for the MF virtual camera (WhatsApp Desktop / Win11)

Protocol read from stdin (matches what main.js writes):
    [4 bytes: big-endian uint32 frame byte length] [that many raw RGBA bytes]
repeated for as long as frames keep arriving.
"""

import argparse
import ctypes
import mmap
import struct
import sys
import threading
import time

import numpy as np

try:
    import pyvirtualcam
except Exception:
    pyvirtualcam = None

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

# Shared-memory mailbox for MF virtual camera (WhatsApp Desktop / Win11)
MF_MAGIC = 0x49545643
MF_VERSION = 1
MF_MAX_W = 1920
MF_MAX_H = 1920
MF_MAX_FRAME_BYTES = MF_MAX_W * MF_MAX_H * 4
MF_HEADER_SIZE = 40
MF_MAPPING_SIZE = MF_HEADER_SIZE + MF_MAX_FRAME_BYTES
MF_MAPPING_NAMES = ["Global\\InspireTechVCamFrame", "Local\\InspireTechVCamFrame"]
MF_MUTEX_NAMES = ["Global\\InspireTechVCamFrameMutex", "Local\\InspireTechVCamFrameMutex"]
MF_EVENT_NAMES = ["Global\\InspireTechVCamFrameEvent", "Local\\InspireTechVCamFrameEvent"]


class MfMailboxWriter:
    def __init__(self):
        self.mm = None
        self.mutex = None
        self.event = None
        self.seq = 0
        self.name_used = None

    def _create_named_objects(self):
        if self.mm is not None:
            return True
        for map_name, mtx_name, evt_name in zip(MF_MAPPING_NAMES, MF_MUTEX_NAMES, MF_EVENT_NAMES):
            try:
                mm = mmap.mmap(-1, MF_MAPPING_SIZE, tagname=map_name)
                mm.seek(0)
                mm.write(b"\x00" * MF_HEADER_SIZE)
                mm.seek(0)
                self.mm = mm
                self.name_used = map_name
                break
            except Exception:
                continue
        if self.mm is None:
            return False
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        for mtx_name in MF_MUTEX_NAMES:
            self.mutex = k32.CreateMutexW(None, False, mtx_name)
            if self.mutex:
                break
        for evt_name in MF_EVENT_NAMES:
            self.event = k32.CreateEventW(None, False, False, evt_name)
            if self.event:
                break
        return True

    def write(self, frame_rgba: bytes, width: int, height: int):
        if not self._create_named_objects():
            return False
        n = width * height * 4
        if n > MF_MAX_FRAME_BYTES or len(frame_rgba) < n:
            return False
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        if self.mutex:
            k32.WaitForSingleObject(self.mutex, 100)
        try:
            self.seq += 1
            ts = int(time.time() * 10_000_000) + 116444736000000000
            header = struct.pack("<IIIIIIQq", MF_MAGIC, MF_VERSION, width, height, width * 4, n, self.seq, ts)
            self.mm.seek(0)
            self.mm.write(header)
            self.mm.write(frame_rgba[:n])
        finally:
            if self.mutex:
                k32.ReleaseMutex(self.mutex)
        if self.event:
            k32.SetEvent(self.event)
        return True

    def close(self):
        try:
            if self.mm:
                self.mm.close()
        except Exception:
            pass
        self.mm = None
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        if self.mutex:
            k32.CloseHandle(self.mutex)
            self.mutex = None
        if self.event:
            k32.CloseHandle(self.event)
            self.event = None


def read_exact(stream, n):
    buf = b""
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            return None
        buf += chunk
    return buf


def make_idle_frame(width, height):
    frame = np.zeros((height, width, 4), dtype=np.uint8)
    frame[:, :, 3] = 255
    return frame


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--width", type=int, required=True)
    parser.add_argument("--height", type=int, required=True)
    parser.add_argument("--fps", type=int, required=True)
    parser.add_argument(
        "--device",
        default="InspireTech Camera",
        help="Registered Unity Capture device name (default: InspireTech Camera)",
    )
    args = parser.parse_args()

    print(
        f"Starting virtual camera {args.width}x{args.height}@{args.fps} "
        f"as '{args.device}' (Unity Capture + MF mailbox)...",
        flush=True,
    )

    frame_size = args.width * args.height * 4
    latest_lock = threading.Lock()
    latest_frame = make_idle_frame(args.width, args.height)
    stop_reader = threading.Event()
    mf = MfMailboxWriter()
    mf.write(latest_frame.tobytes(), args.width, args.height)

    def stdin_loop():
        nonlocal latest_frame
        stdin = sys.stdin.buffer
        try:
            while not stop_reader.is_set():
                header = read_exact(stdin, 4)
                if header is None:
                    print("stdin closed - stopping.", flush=True)
                    break
                (length,) = struct.unpack(">I", header)

                payload = read_exact(stdin, length)
                if payload is None:
                    print("stdin closed mid-frame - stopping.", flush=True)
                    break

                if length != frame_size:
                    print(
                        f"Got {length} bytes, expected {frame_size} - skipping frame.",
                        flush=True,
                    )
                    continue

                frame = np.frombuffer(payload, dtype=np.uint8).reshape(
                    (args.height, args.width, 4)
                ).copy()
                frame[:, :, 3] = 255
                mf.write(frame.tobytes(), args.width, args.height)
                with latest_lock:
                    latest_frame = frame
        finally:
            stop_reader.set()

    reader = threading.Thread(target=stdin_loop, name="virtualcam-stdin", daemon=True)
    reader.start()

    if pyvirtualcam is None:
        print("pyvirtualcam not available; running MF mailbox feeder only.", flush=True)
        try:
            while not stop_reader.is_set():
                with latest_lock:
                    frame = latest_frame
                mf.write(frame.tobytes(), args.width, args.height)
                time.sleep(1 / max(args.fps, 1))
        finally:
            stop_reader.set()
            reader.join(timeout=2.0)
            mf.close()
        return

    cam_ctx = None
    # Prefer OBS Virtual Camera (works on Windows 10 & 11, incl. WhatsApp Desktop).
    for backend, device in (("obs", None), ("unitycapture", args.device)):
        try:
            cam_ctx = pyvirtualcam.Camera(
                width=args.width,
                height=args.height,
                fps=args.fps,
                fmt=pyvirtualcam.PixelFormat.RGBA,
                backend=backend,
                device=device,
            )
            print(f"Using virtual camera backend: {backend}", flush=True)
            break
        except Exception as err:
            print(f"Backend {backend} unavailable ({err})", flush=True)

    if cam_ctx is None:
        print("No DirectShow virtual camera backend available; running MF mailbox feeder only.", flush=True)
        try:
            while not stop_reader.is_set():
                with latest_lock:
                    frame = latest_frame
                mf.write(frame.tobytes(), args.width, args.height)
                time.sleep(1 / max(args.fps, 1))
        finally:
            stop_reader.set()
            reader.join(timeout=2.0)
            mf.close()
        return

    with cam_ctx as cam:
        print(f"Virtual camera active as: {cam.device}", flush=True)
        print("Calling apps should now be able to select this as a camera.", flush=True)
        cam.send(latest_frame)

        while not stop_reader.is_set():
            with latest_lock:
                frame = latest_frame
            try:
                cam.send(frame)
                cam.sleep_until_next_frame()
            except Exception as err:
                print(f"sender stopped: {err}", flush=True)
                break

    stop_reader.set()
    reader.join(timeout=2.0)
    mf.close()


if __name__ == "__main__":
    main()
