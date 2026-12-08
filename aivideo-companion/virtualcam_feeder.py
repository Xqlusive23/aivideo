"""
virtualcam_feeder.py - receives raw RGBA video frames from Electron's main
process (main.js) over stdin, and pushes each one into:
  1) DroidCam virtual camera shared memory (WhatsApp Desktop on Win10/11) when available
  2) Unity Capture / OBS DirectShow virtual camera via pyvirtualcam when available
  3) MF virtual camera shared-memory mailbox (Win11 MF path) when available

Protocol read from stdin:
    [4 bytes: big-endian uint32 frame byte length] [that many raw RGBA bytes]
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

# DroidCam "Video" kernel driver shared-memory protocol (same as imsi-tech)
DC_MAPPING = b"DroidCamOBS_VideoOut1"
DC_WRITE_EVENT = b"DroidCamOBS_VideoWr1"
DC_READ_EVENT = b"DroidCamOBS_VideoRd1"
DC_MAX_W = 3860
DC_MAX_H = 2160
DC_HEADER_SIZE = 1024
DC_MAP_SIZE = DC_HEADER_SIZE + DC_MAX_W * DC_MAX_H * 3
DC_CONTROL = 0x02020101
DC_FORMAT_YUY2 = 844715353
DC_DEFAULT_W = 1280
DC_DEFAULT_H = 720
DC_DEFAULT_INTERVAL = 333333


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


class DroidCamWriter:
    def __init__(self):
        self.k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self.mapping = None
        self.view = None
        self.write_event = None
        self.read_event = None
        self.width = DC_DEFAULT_W
        self.height = DC_DEFAULT_H
        self.interval = DC_DEFAULT_INTERVAL
        self.yuyv = bytearray(self.width * self.height * 2)
        self._map_key = None
        self._col = None
        self._row = None
        self._lock = threading.Lock()

    def open(self):
        if self.view:
            return True
        FILE_MAP_ALL_ACCESS = 0x000F001F
        PAGE_READWRITE = 0x04
        INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
        self.k32.CreateFileMappingA.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_char_p]
        self.k32.CreateFileMappingA.restype = ctypes.c_void_p
        self.k32.MapViewOfFile.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_size_t]
        self.k32.MapViewOfFile.restype = ctypes.c_void_p
        self.k32.UnmapViewOfFile.argtypes = [ctypes.c_void_p]
        self.k32.CreateEventA.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_char_p]
        self.k32.CreateEventA.restype = ctypes.c_void_p
        self.k32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        self.k32.WaitForSingleObject.restype = ctypes.c_uint32
        self.k32.SetEvent.argtypes = [ctypes.c_void_p]
        self.k32.ResetEvent.argtypes = [ctypes.c_void_p]
        self.k32.CloseHandle.argtypes = [ctypes.c_void_p]
        mapping = self.k32.CreateFileMappingA(INVALID_HANDLE_VALUE, None, PAGE_READWRITE, 0, DC_MAP_SIZE, DC_MAPPING)
        if not mapping:
            return False
        view = self.k32.MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, DC_MAP_SIZE)
        if not view:
            self.k32.CloseHandle(mapping)
            return False
        write_event = self.k32.CreateEventA(None, 1, 1, DC_WRITE_EVENT)
        read_event = self.k32.CreateEventA(None, 1, 1, DC_READ_EVENT)
        if not write_event or not read_event:
            if write_event: self.k32.CloseHandle(write_event)
            if read_event: self.k32.CloseHandle(read_event)
            self.k32.UnmapViewOfFile(view)
            self.k32.CloseHandle(mapping)
            return False
        self.mapping, self.view, self.write_event, self.read_event = mapping, view, write_event, read_event
        self._sync_header()
        print(f"DroidCam virtual camera channel opened ({self.width}x{self.height}).", flush=True)
        return True

    def _sync_header(self):
        try:
            data = ctypes.string_at(self.view, DC_HEADER_SIZE)
            version, control, checksum, w, h, interval, fmt = struct.unpack_from('<iiiiiii', data, 0)
            if control == DC_CONTROL and (interval ^ w ^ h) == checksum and fmt == DC_FORMAT_YUY2 and 2 <= w <= DC_MAX_W and 2 <= h <= DC_MAX_H:
                if w != self.width or h != self.height:
                    self.width, self.height, self.interval = w, h, interval
                    self.yuyv = bytearray(self.width * self.height * 2)
                    self._map_key = None
        except Exception:
            pass

    def _ensure_map(self, src_w, src_h):
        key = (src_w, src_h, self.width, self.height)
        if key == self._map_key:
            return
        src_land = src_w >= src_h
        dst_land = self.width >= self.height
        contain = src_land != dst_land
        scale = min(self.width / src_w, self.height / src_h) if contain else max(self.width / src_w, self.height / src_h)
        draw_w = src_w * scale
        draw_h = src_h * scale
        off_x = (self.width - draw_w) / 2
        off_y = (self.height - draw_h) / 2
        col = []
        for x in range(self.width):
            if contain and (x + 0.5 < off_x or x + 0.5 >= off_x + draw_w):
                col.append(-1)
            else:
                sx = int((x + 0.5 - off_x) / scale)
                col.append(max(0, min(src_w - 1, sx)))
        row = []
        for y in range(self.height):
            if contain and (y + 0.5 < off_y or y + 0.5 >= off_y + draw_h):
                row.append(-1)
            else:
                sy = int((y + 0.5 - off_y) / scale)
                row.append(max(0, min(src_h - 1, sy)))
        self._col, self._row, self._map_key = col, row, key

    @staticmethod
    def _clamp(v):
        return 0 if v < 0 else 255 if v > 255 else int(v)

    def _rgba_to_yuyv(self, rgba: bytes, src_w: int, src_h: int):
        self._sync_header()
        frame = memoryview(rgba)
        out = self.yuyv
        di = 0
        if src_w == self.width and src_h == self.height:
            for y in range(self.height):
                row_off = y * self.width * 4
                for x in range(0, self.width, 2):
                    i0 = row_off + x * 4
                    i1 = i0 if x + 1 >= self.width else i0 + 4
                    r0,g0,b0 = frame[i0], frame[i0+1], frame[i0+2]
                    r1,g1,b1 = frame[i1], frame[i1+1], frame[i1+2]
                    out[di] = self._clamp(((66*r0 + 129*g0 + 25*b0 + 128) >> 8) + 16)
                    out[di+1] = self._clamp(((-38*r0 - 74*g0 + 112*b0 + 128) >> 8) + 128)
                    out[di+2] = self._clamp(((66*r1 + 129*g1 + 25*b1 + 128) >> 8) + 16)
                    out[di+3] = self._clamp(((112*r0 - 94*g0 - 18*b0 + 128) >> 8) + 128)
                    di += 4
            return out
        self._ensure_map(src_w, src_h)
        for y in range(self.height):
            sy = self._row[y]
            if sy < 0:
                for x in range(0, self.width, 2):
                    out[di:di+4] = b'\x10\x80\x10\x80'; di += 4
                continue
            row_off = sy * src_w * 4
            for x in range(0, self.width, 2):
                sx0 = self._col[x]; sx1 = self._col[x+1 if x+1 < self.width else x]
                if sx0 < 0 or sx1 < 0:
                    out[di:di+4] = b'\x10\x80\x10\x80'; di += 4; continue
                i0 = row_off + sx0 * 4; i1 = row_off + sx1 * 4
                r0,g0,b0 = frame[i0], frame[i0+1], frame[i0+2]
                r1,g1,b1 = frame[i1], frame[i1+1], frame[i1+2]
                out[di] = self._clamp(((66*r0 + 129*g0 + 25*b0 + 128) >> 8) + 16)
                out[di+1] = self._clamp(((-38*r0 - 74*g0 + 112*b0 + 128) >> 8) + 128)
                out[di+2] = self._clamp(((66*r1 + 129*g1 + 25*b1 + 128) >> 8) + 16)
                out[di+3] = self._clamp(((112*r0 - 94*g0 - 18*b0 + 128) >> 8) + 128)
                di += 4
        return out

    def write(self, frame_rgba: bytes, src_w: int, src_h: int):
        with self._lock:
            if not self.view and not self.open():
                return False
            try:
                self.k32.ResetEvent(self.write_event)
                ready = self.k32.WaitForSingleObject(self.read_event, 5) == 0
                if not ready:
                    self.k32.SetEvent(self.write_event)
                    return False
                yuyv = self._rgba_to_yuyv(frame_rgba, src_w, src_h)
                dest = (ctypes.c_ubyte * len(yuyv)).from_address(self.view + DC_HEADER_SIZE)
                dest[:] = yuyv
                self.k32.SetEvent(self.write_event)
                return True
            except Exception:
                return False

    def close(self):
        for name in ('write_event','read_event'):
            h = getattr(self, name)
            if h:
                try: self.k32.CloseHandle(h)
                except Exception: pass
                setattr(self, name, None)
        if self.view:
            try: self.k32.UnmapViewOfFile(self.view)
            except Exception: pass
            self.view = None
        if self.mapping:
            try: self.k32.CloseHandle(self.mapping)
            except Exception: pass
            self.mapping = None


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
    parser.add_argument("--device", default="OBS Virtual Camera")
    args = parser.parse_args()

    print(
        f"Starting virtual camera {args.width}x{args.height}@{args.fps} as '{args.device}' (DroidCam + DirectShow + MF mailbox)...",
        flush=True,
    )

    frame_size = args.width * args.height * 4
    latest_lock = threading.Lock()
    latest_frame = make_idle_frame(args.width, args.height)
    stop_reader = threading.Event()
    mf = MfMailboxWriter()
    mf.write(latest_frame.tobytes(), args.width, args.height)
    droidcam = DroidCamWriter()
    if droidcam.open():
        droidcam.write(latest_frame.tobytes(), args.width, args.height)
    else:
        print("DroidCam virtual camera channel not available (this is ok if driver not installed).", flush=True)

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
                    print(f"Got {length} bytes, expected {frame_size} - skipping frame.", flush=True)
                    continue

                frame = np.frombuffer(payload, dtype=np.uint8).reshape((args.height, args.width, 4)).copy()
                frame[:, :, 3] = 255
                with latest_lock:
                    latest_frame = frame
        finally:
            stop_reader.set()

    reader = threading.Thread(target=stdin_loop, name="virtualcam-stdin", daemon=True)
    reader.start()

    cam_ctx = None
    if pyvirtualcam is not None:
        # Prefer OBS Virtual Camera, then Unity Capture. DroidCam is fed separately via shared memory.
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
                print(f"Using DirectShow virtual camera backend: {backend}", flush=True)
                break
            except Exception as err:
                print(f"Backend {backend} unavailable ({err})", flush=True)

    if cam_ctx is None:
        print("No DirectShow virtual camera backend; running DroidCam/MF mailbox feeder only.", flush=True)
        try:
            while not stop_reader.is_set():
                with latest_lock:
                    frame = latest_frame
                rgba = frame.tobytes()
                mf.write(rgba, args.width, args.height)
                droidcam.write(rgba, args.width, args.height)
                time.sleep(1 / max(args.fps, 1))
        finally:
            stop_reader.set()
            reader.join(timeout=2.0)
            mf.close()
            droidcam.close()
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
                rgba = frame.tobytes()
                # Feed DroidCam/MF from the same paced loop to avoid cross-thread races/glitches.
                droidcam.write(rgba, args.width, args.height)
                mf.write(rgba, args.width, args.height)
                cam.sleep_until_next_frame()
            except Exception as err:
                print(f"sender stopped: {err}", flush=True)
                break

    stop_reader.set()
    reader.join(timeout=2.0)
    mf.close()
    droidcam.close()


if __name__ == "__main__":
    main()
