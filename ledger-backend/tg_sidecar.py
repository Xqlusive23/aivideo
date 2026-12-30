import asyncio
import base64
import collections
import hashlib
import ipaddress
import json
import logging
import os
import re
import secrets
import shutil
import socket
import sqlite3
import struct
import time
from pathlib import Path

from aiohttp import web
from ntgcalls import MediaSource, StreamMode
from telethon import TelegramClient, errors, functions, types
from telethon.sessions import StringSession
from pytgcalls import PyTgCalls, filters as fl
from pytgcalls.exceptions import CallBusy, CallDeclined, CallDiscarded, TimedOutAnswer
from pytgcalls.list_to_cmd import list_to_cmd
from pytgcalls.types import CallConfig, ChatUpdate, Device, Direction, RecordStream
from pytgcalls.types.raw import AudioParameters, AudioStream, Stream, VideoParameters, VideoStream
from pytgcalls.methods.utilities.stream_params import StreamParams
from tg_i420 import i420_to_jpeg

BASE_DIR = Path(__file__).resolve().parent


def load_env_fallback():
    env_path = BASE_DIR / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


load_env_fallback()

API_ID = int(os.environ.get("TELEGRAM_API_ID") or 0)
API_HASH = (os.environ.get("TELEGRAM_API_HASH") or "").strip()
SIDECAR_KEY = os.environ.get("TELEGRAM_SIDECAR_KEY") or ""
PORT = int(os.environ.get("TELEGRAM_SIDECAR_PORT") or 3003)
DB_PATH = Path(os.environ.get("TG_SIDECAR_DB") or os.environ.get("DB_PATH") or (BASE_DIR / "ledger.db"))
FFMPEG = os.environ.get("FFMPEG_BIN") or shutil.which("ffmpeg") or "ffmpeg"
MEDIA_DIR = BASE_DIR / "tg_call_media"
MEDIA_DIR.mkdir(parents=True, exist_ok=True)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logging.getLogger("telethon").setLevel(logging.WARNING)
log = logging.getLogger("tg-sidecar")

db_lock = asyncio.Lock()
db_conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=30)
db_conn.execute("PRAGMA journal_mode=WAL")
db_conn.execute(
    "CREATE TABLE IF NOT EXISTS telegram_py_sessions ("
    "token TEXT PRIMARY KEY, session TEXT, phone TEXT, phone_code_hash TEXT, updated_at INTEGER)"
)
db_conn.commit()


def now_ms():
    return int(time.time() * 1000)


def gramjs_to_telethon_session(value):
    value = str(value or "").strip()
    if not value:
        return ""
    raw = base64.b64decode(value[1:] if value[0] == "1" else value)
    dc_id = raw[0]
    addr_len = int.from_bytes(raw[1:3], "big")
    if not (0 < addr_len <= 128 and len(raw) == 5 + addr_len + 256):
        raise ValueError("Unrecognized session format.")
    addr = raw[3 : 3 + addr_len].decode("ascii")
    if not addr or any(ord(c) < 32 or ord(c) > 126 for c in addr):
        raise ValueError("Session is not in ASCII host format.")
    port = int.from_bytes(raw[3 + addr_len : 5 + addr_len], "big")
    key = raw[5 + addr_len : 5 + addr_len + 256]
    try:
        ip_obj = ipaddress.ip_address(addr)
    except ValueError:
        infos = socket.getaddrinfo(addr, port, socket.AF_INET, socket.SOCK_STREAM)
        ip_obj = ipaddress.ip_address(infos[0][4][0])
    ip_bytes = ip_obj.packed
    packed = struct.pack(f">B{len(ip_bytes)}sH256s", dc_id, ip_bytes, port, key)
    return "1" + base64.urlsafe_b64encode(packed).decode("ascii")


def migrate_legacy_sessions():
    try:
        rows = db_conn.execute("SELECT token, session, phone, phone_code_hash FROM telegram_sessions").fetchall()
    except sqlite3.OperationalError:
        return
    for token, session_str, phone, phone_hash in rows:
        if not session_str:
            continue
        existing = db_conn.execute("SELECT token FROM telegram_py_sessions WHERE token = ?", (token,)).fetchone()
        if existing:
            continue
        try:
            converted = gramjs_to_telethon_session(session_str)
            db_conn.execute(
                "INSERT OR REPLACE INTO telegram_py_sessions (token, session, phone, phone_code_hash, updated_at) VALUES (?,?,?,?,?)",
                (token, converted, phone or "", phone_hash or "", now_ms()),
            )
        except Exception as exc:
            log.warning("Could not migrate legacy session: %s", exc)
    db_conn.commit()


migrate_legacy_sessions()


def get_db_row(token):
    cur = db_conn.execute(
        "SELECT token, session, phone, phone_code_hash FROM telegram_py_sessions WHERE token = ?",
        (token,),
    )
    return cur.fetchone()


def save_db_patch(token, **patch):
    prev = get_db_row(token)
    session = patch.get("session", prev[1] if prev else "") or ""
    phone = patch.get("phone", prev[2] if prev else "") or ""
    phone_code_hash = patch.get("phone_code_hash", prev[3] if prev else "") or ""
    db_conn.execute(
        "INSERT INTO telegram_py_sessions (token, session, phone, phone_code_hash, updated_at) VALUES (?,?,?,?,?) "
        "ON CONFLICT(token) DO UPDATE SET session=excluded.session, phone=excluded.phone, "
        "phone_code_hash=excluded.phone_code_hash, updated_at=excluded.updated_at",
        (token, session, phone, phone_code_hash, now_ms()),
    )
    db_conn.commit()


def clean_phone(value):
    s = re.sub(r"[\s()-]", "", str(value or "").strip())
    if s.startswith("00"):
        s = "+" + s[2:]
    digits = "".join(ch for ch in s if ch.isdigit())
    return "+" + digits if digits else ""


def valid_phone(phone):
    return bool(re.match(r"^\+[1-9]\d{7,14}$", phone or ""))


def friendly_error(exc, fallback="Telegram request failed."):
    name = exc.__class__.__name__
    if isinstance(exc, errors.PhoneCodeInvalidError) or "PhoneCodeInvalid" in name:
        return "Telegram rejected that login code. Check the code and try again."
    if isinstance(exc, errors.PhoneCodeExpiredError) or "PhoneCodeExpired" in name:
        return "That Telegram code expired. Tap Send code for a new one."
    if isinstance(exc, (errors.PhoneNumberInvalidError, errors.PhoneNumberUnoccupiedError)) or "PhoneNumberInvalid" in name:
        return "Invalid phone number. Include your country code (for example +234...)."
    if isinstance(exc, errors.PhoneNumberBannedError):
        return "This phone number is banned from Telegram."
    if isinstance(exc, errors.PasswordHashInvalidError):
        return "Incorrect Telegram 2FA password."
    if isinstance(exc, errors.FloodWaitError):
        return f"Telegram rate limit reached. Wait {exc.seconds} seconds before trying again."
    if isinstance(exc, errors.UserPrivacyRestrictedError):
        return "This user restricts privacy and cannot receive this action."
    msg = str(exc or "").strip()
    return msg[:220] if msg else fallback


def normalize_user(u):
    if not u:
        return None
    name = " ".join(x for x in [getattr(u, "first_name", None), getattr(u, "last_name", None)] if x).strip()
    return {
        "id": str(u.id),
        "name": name or getattr(u, "username", None) or "Telegram user",
        "username": getattr(u, "username", None) or "",
        "phone": getattr(u, "phone", None) or "",
        "accessHash": str(u.access_hash) if getattr(u, "access_hash", None) is not None else "",
        "isUser": True,
    }


def build_input_user(chat_id, access_hash=""):
    cid = int(str(chat_id).strip())
    ah = str(access_hash or "").strip()
    if ah and ah.lstrip("-").isdigit():
        return types.InputUser(user_id=cid, access_hash=int(ah))
    return types.InputUser(user_id=cid, access_hash=0)


async def resolve_input_peer(client, chat_id, access_hash=""):
    cid = int(str(chat_id).strip())
    ah = str(access_hash or "").strip()
    if ah and ah.lstrip("-").isdigit():
        return types.InputPeerUser(user_id=cid, access_hash=int(ah))
    return await client.get_input_entity(cid)


_BLANK_JPEG_CACHE = b""


async def get_blank_jpeg():
    global _BLANK_JPEG_CACHE
    if _BLANK_JPEG_CACHE:
        return _BLANK_JPEG_CACHE
    proc = await asyncio.create_subprocess_exec(
        FFMPEG, "-v", "quiet", "-f", "lavfi", "-i", "color=c=black:s=540x960",
        "-frames:v", "1", "-q:v", "4", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    out, _ = await asyncio.wait_for(proc.communicate(), timeout=15)
    if not out:
        raise RuntimeError("Could not generate blank frame.")
    _BLANK_JPEG_CACHE = out
    return out


class UserSession:
    def __init__(self, token):
        self.token = token
        self.client = None
        self.calls = None
        self.calls_started = False
        self.calls_error = ""
        self.lock = asyncio.Lock()
        self.calls_lock = asyncio.Lock()
        self.phone_code_hash = None
        self.phone = ""
        self.call_state = {"status": "idle", "chatId": "", "error": "", "updatedAt": now_ms()}
        self.call_task = None
        self.latest_jpeg = b""
        self.frame_server = None
        self.frame_port = 0
        self.frame_clients = {}
        self.broadcast_task = None
        self.remote_jpeg = b""
        self._last_remote_convert = 0.0
        self._last_remote_poll = 0.0
        self.mic_ws_clients = set()
        self.mic_queue = collections.deque()
        self.mic_in_buf = bytearray()
        self.mic_muted = False
        self.mic_pump_task = None
        self.remote_pcm_buf = bytearray()

    async def ensure_client(self):
        async with self.lock:
            if self.client is None:
                row = get_db_row(self.token)
                session_str = row[1] if row else ""
                self.client = TelegramClient(StringSession(session_str or ""), API_ID, API_HASH, connection_retries=3)
            if not self.client.is_connected():
                await asyncio.wait_for(self.client.connect(), timeout=30)
        return self.client

    async def persist_session(self, **extra):
        if self.client is not None:
            extra["session"] = self.client.session.save()
        save_db_patch(self.token, **extra)

    async def ensure_calls(self):
        client = await self.ensure_client()
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram not connected.")
        async with self.calls_lock:
            if self.calls is None:
                self.calls = PyTgCalls(client)

                @self.calls.on_update(fl.chat_update(ChatUpdate.Status.LEFT_CALL))
                async def _on_left(_, update):
                    if self.call_state.get("chatId") == str(update.chat_id) and self.call_state.get("status") in ("ringing", "active"):
                        self.call_state.update(status="ended", updatedAt=now_ms())
                        self.remote_jpeg = b""
                        await self.stop_mic_audio()

                @self.calls.on_update(fl.stream_frame(devices=Device.CAMERA | Device.SCREEN))
                async def _on_remote_video(_, update):
                    await self.handle_remote_frames(update)

                @self.calls.on_update(fl.stream_frame(directions=Direction.INCOMING))
                async def _on_remote_audio(_, update):
                    await self.handle_remote_audio_frames(update)
            if not self.calls_started:
                await self.calls.start()
                self.calls_started = True
            self.calls_error = ""
            return self.calls

    async def ensure_frame_server(self):
        if self.frame_server is not None:
            return
        self.frame_server = await asyncio.start_server(self._on_frame_client, "127.0.0.1", 0)
        self.frame_port = self.frame_server.sockets[0].getsockname()[1]
        if self.broadcast_task is None or self.broadcast_task.done():
            self.broadcast_task = asyncio.create_task(self._frame_broadcast_loop())
        log.info("Live video frame server listening on 127.0.0.1:%s", self.frame_port)

    async def _on_frame_client(self, reader, writer):
        q = asyncio.Queue(maxsize=1)
        self.frame_clients[writer] = q
        try:
            while True:
                data = await q.get()
                writer.write(data)
                await writer.drain()
        except BaseException:
            pass
        finally:
            self.frame_clients.pop(writer, None)
            try:
                writer.close()
            except Exception:
                pass

    async def _frame_broadcast_loop(self):
        try:
            while True:
                await asyncio.sleep(1 / 15)
                data = self.latest_jpeg
                if not data or not self.frame_clients:
                    continue
                for q in list(self.frame_clients.values()):
                    try:
                        if q.full():
                            q.get_nowait()
                        q.put_nowait(data)
                    except Exception:
                        pass
        except asyncio.CancelledError:
            pass

    async def close_frame_clients(self):
        for w in list(self.frame_clients.keys()):
            try:
                w.close()
            except Exception:
                pass
        self.frame_clients.clear()

    async def stop_frame_server(self):
        await self.close_frame_clients()
        if self.broadcast_task is not None:
            self.broadcast_task.cancel()
            try:
                await self.broadcast_task
            except BaseException:
                pass
            self.broadcast_task = None
        if self.frame_server is not None:
            try:
                self.frame_server.close()
                await self.frame_server.wait_closed()
            except Exception:
                pass
            self.frame_server = None

    async def convert_seed_jpeg(self, raw):
        try:
            proc = await asyncio.create_subprocess_exec(
                FFMPEG, "-v", "quiet", "-f", "image2pipe", "-i", "pipe:0",
                "-vf", "scale=540:960:force_original_aspect_ratio=decrease,pad=540:960:(ow-iw)/2:(oh-ih)/2",
                "-frames:v", "1", "-q:v", "4", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            out, _ = await asyncio.wait_for(proc.communicate(input=raw), timeout=15)
            if out and len(out) > 100:
                return out
        except Exception as e:
            log.warning("Seed image conversion failed: %s", e)
        return raw

    async def clear_calls_runtime(self):
        if self.call_task and not self.call_task.done():
            self.call_task.cancel()
            try:
                await self.call_task
            except BaseException:
                pass
        self.call_task = None
        if self.calls and self.calls_started:
            try:
                await self.calls.stop()
            except Exception:
                pass
        self.calls = None
        self.calls_started = False
        await self.stop_frame_server()

    async def disconnect_all(self):
        await self.clear_calls_runtime()
        async with self.lock:
            if self.client is not None:
                try:
                    await self.client.disconnect()
                except Exception:
                    pass
        self.client = None

    async def handle_remote_frames(self, update):
        try:
            if getattr(update, "direction", None) == Direction.OUTGOING:
                return
            if self.call_state.get("status") not in ("active", "ringing"):
                return
            now = time.monotonic()
            # Skip I420->JPEG conversion entirely when the browser isn't viewing the PiP.
            if now - self._last_remote_poll > 1.5:
                return
            if now - self._last_remote_convert < 0.16:
                return
            frames = getattr(update, "frames", None) or []
            if not frames:
                return
            f = frames[0]
            info = getattr(f, "info", None)
            if not info:
                return
            self._last_remote_convert = now
            try:
                rot = int(getattr(info, "rotation", 0) or 0)
            except Exception:
                rot = int(getattr(getattr(info, "rotation", 0), "value", 0) or 0)
            jpeg = await asyncio.to_thread(i420_to_jpeg, bytes(f.frame), info.width, info.height, rot, 360, 78)
            if jpeg:
                self.remote_jpeg = jpeg
        except Exception:
            pass

    async def handle_remote_audio_frames(self, update):
        try:
            if getattr(update, "direction", None) != Direction.INCOMING:
                return
            dev = getattr(update, "device", None)
            if dev is not None and ((dev & Device.CAMERA) or (dev & Device.SCREEN)):
                return
            if self.call_state.get("status") not in ("active", "ringing"):
                return
            if not self.mic_ws_clients:
                return
            frames = getattr(update, "frames", None) or []
            for f in frames:
                data = bytes(getattr(f, "frame", b"") or b"")
                if data:
                    self.remote_pcm_buf.extend(data)
            chunk_size = 1920  # 20ms at 48 kHz mono s16le
            while len(self.remote_pcm_buf) >= chunk_size and self.mic_ws_clients:
                block = bytes(self.remote_pcm_buf[:chunk_size])
                del self.remote_pcm_buf[:chunk_size]
                payload = b"\x02" + block
                dead = []
                for ws in list(self.mic_ws_clients):
                    try:
                        await ws.send_bytes(payload)
                    except Exception:
                        dead.append(ws)
                for w in dead:
                    self.mic_ws_clients.discard(w)
            if len(self.remote_pcm_buf) > 96000:
                del self.remote_pcm_buf[:len(self.remote_pcm_buf) - 96000]
        except Exception:
            pass

    async def _mic_pump_loop(self, chat_id_int, calls):
        # Push 10ms frames (960 bytes @ 48kHz mono s16le) at exact real-time cadence via
        # PyTgCalls EXTERNAL microphone so recipient hears real voice, not silence.
        silence10 = b"\x00" * 960
        next_tick = time.monotonic()
        try:
            while self.call_state.get("status") in ("ringing", "active"):
                for _ in range(2):
                    if self.mic_muted or not self.mic_queue:
                        frame = silence10
                    else:
                        frame = self.mic_queue.popleft()
                        if len(frame) < 960:
                            frame = frame + b"\x00" * (960 - len(frame))
                    try:
                        await calls.send_frame(chat_id_int, Device.MICROPHONE, frame)
                    except Exception:
                        pass
                next_tick += 0.02
                now = time.monotonic()
                if now - next_tick > 0.1:
                    next_tick = now
                delay = next_tick - now
                if delay > 0:
                    await asyncio.sleep(delay)
        except asyncio.CancelledError:
            pass
        except Exception as e:
            log.warning("mic pump stopped: %s", e)

    async def stop_mic_audio(self):
        task = self.mic_pump_task
        self.mic_pump_task = None
        if task and not task.done():
            task.cancel()
            try:
                await task
            except BaseException:
                pass
        self.mic_queue.clear()
        self.mic_in_buf.clear()
        self.remote_pcm_buf.clear()
        for ws in list(self.mic_ws_clients):
            try:
                await ws.close()
            except Exception:
                pass
        self.mic_ws_clients.clear()

    async def _run_call(self, chat_id_int, stream, peer_chat_id):
        self.call_state = {"status": "ringing", "chatId": str(peer_chat_id), "error": "", "reason": "play_started", "updatedAt": now_ms()}
        try:
            calls = await self.ensure_calls()
            await calls.play(chat_id_int, stream, CallConfig(timeout=60))
            if self.call_state.get("status") not in ("ended",):
                self.call_state.update(status="active", error="", reason="play_returned", updatedAt=now_ms())
                if self.mic_pump_task is None or self.mic_pump_task.done():
                    self.mic_pump_task = asyncio.create_task(self._mic_pump_loop(chat_id_int, calls))
                try:
                    rec = RecordStream(audio=True, camera=True, audio_parameters=AudioParameters(48000, 1))
                    media_desc = await StreamParams.get_record_params(rec)
                    await calls._binding.set_stream_sources(chat_id_int, StreamMode.PLAYBACK, media_desc)
                except Exception as se:
                    log.warning("Incoming audio/video sink setup failed: %s", se)
        except asyncio.CancelledError:
            self.call_state.update(status="ended", reason="task_cancelled", updatedAt=now_ms())
        except CallBusy:
            self.call_state.update(status="busy", error="Contact is busy on another call.", reason="CallBusy", updatedAt=now_ms())
        except CallDeclined:
            self.call_state.update(status="declined", error="Call declined.", reason="CallDeclined", updatedAt=now_ms())
        except TimedOutAnswer:
            self.call_state.update(status="missed", error="No answer.", reason="TimedOutAnswer", updatedAt=now_ms())
        except CallDiscarded:
            self.call_state.update(status="ended", error="Call ended.", reason="CallDiscarded", updatedAt=now_ms())
        except Exception as exc:
            log.exception("P2P call failed")
            fallback_msg = f"{type(exc).__name__}: Telegram call failed" if not str(exc).strip() else str(exc).strip()
            self.call_state.update(status="error", error=friendly_error(exc, fallback_msg)[:240], reason=type(exc).__name__, updatedAt=now_ms())
        finally:
            self.call_task = None

    async def start_p2p_call(self, chat_id, access_hash, image_data):
        client = await self.ensure_client()
        if not await client.is_user_authorized():
            raise RuntimeError("Telegram not connected.")
        if self.call_state.get("status") in ("ringing", "active"):
            await self.end_p2p_call("replaced_by_new_call")

        await self.close_frame_clients()
        self.remote_jpeg = b""
        self.latest_jpeg = await get_blank_jpeg()
        await self.ensure_frame_server()

        if access_hash:
            input_user = build_input_user(chat_id, access_hash)
            entity = await client.get_entity(input_user)
            await client.get_input_entity(entity)
            chat_id_int = int(entity.id)
        else:
            chat_id_int = int(str(chat_id))
            await client.get_input_entity(chat_id_int)

        await self.ensure_calls()

        vp = VideoParameters(540, 960, 15)
        ap = AudioParameters(48000, 1)
        # IMPORTANT: MediaSource.SHELL on Linux runs bp::shell(cmd).exe() which calls
        # environment::find_executable(argv[0]) — a PATH-only search that returns ""
        # for absolute paths, causing execve("") ENOENT. Pass bare "ffmpeg" (resolved
        # via PATH; telegramBridge.js prepends our static ffmpeg dir to PATH).
        video_cmd = list_to_cmd([
            "ffmpeg", "-v", "quiet", "-fflags", "nobuffer",
            "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", "15",
            "-i", f"tcp://127.0.0.1:{self.frame_port}",
            "-f", "rawvideo", "-pix_fmt", "yuv420p", "-r", "15",
            "pipe:1",
        ])
        # Real microphone audio via MediaSource.EXTERNAL + send_frame (fed by mic WS pump),
        # instead of silent anullsrc. Video shell command unchanged.
        stream = Stream(
            microphone=AudioStream(MediaSource.EXTERNAL, "", ap),
            camera=VideoStream(MediaSource.SHELL, video_cmd, vp),
        )
        self.call_task = asyncio.create_task(self._run_call(chat_id_int, stream, chat_id))
        return {"ok": True, "status": "ringing"}

    async def end_p2p_call(self, reason="api_end"):
        self.call_state.update(status="ended", reason=str(reason or "api_end")[:240], updatedAt=now_ms())
        chat_id_str = str(self.call_state.get("chatId") or "")
        if self.calls and chat_id_str:
            try:
                await asyncio.wait_for(self.calls._app.discard_call(int(chat_id_str), False), timeout=8)
            except BaseException:
                pass
            try:
                await self.calls._binding.stop(int(chat_id_str))
            except BaseException:
                pass
        task = self.call_task
        self.call_task = None
        if task and not task.done():
            task.cancel()
            try:
                await task
            except BaseException:
                pass
        await self.stop_mic_audio()
        await self.close_frame_clients()
        self.remote_jpeg = b""
        return {"ok": True, "status": "ended"}


sessions = {}
sessions_lock = asyncio.Lock()


async def get_session(token):
    async with sessions_lock:
        s = sessions.get(token)
        if s is None:
            s = UserSession(token)
            sessions[token] = s
        return s


def json_error(message, status=400):
    return web.json_response({"error": message}, status=status)


@web.middleware
async def auth_mw(request, handler):
    if request.path == "/internal/health":
        return await handler(request)
    if not SIDECAR_KEY or not secrets.compare_digest(request.headers.get("X-TG-Sidecar-Key", ""), SIDECAR_KEY):
        return json_error("Unauthorized sidecar request.", 401)
    token = request.headers.get("X-User-Token", "").strip()
    if not token:
        return json_error("Missing user token.", 401)
    request["user_token"] = token
    return await handler(request)


async def body_json(request):
    try:
        return await request.json()
    except Exception:
        return {}


async def handle_health(request):
    return web.json_response({"ok": True})


async def handle_call_audio_ws(request):
    token = request["user_token"]
    s = await get_session(token)
    ws = web.WebSocketResponse(max_msg_size=65536, heartbeat=20)
    await ws.prepare(request)
    s.mic_ws_clients.add(ws)
    try:
        await ws.send_str(json.dumps({"type": "ready", "app": "telegram"}))
        async for msg in ws:
            if msg.type == web.WSMsgType.BINARY:
                data = bytes(msg.data or b"")
                if len(data) > 1 and data[0] == 0x01:
                    s.mic_in_buf.extend(data[1:])
                    while len(s.mic_in_buf) >= 960:
                        frame = bytes(s.mic_in_buf[:960])
                        del s.mic_in_buf[:960]
                        s.mic_queue.append(frame)
                    # Cap mic queue at ~200ms so mic never lags behind speech.
                    while len(s.mic_queue) > 20:
                        s.mic_queue.popleft()
            elif msg.type == web.WSMsgType.TEXT:
                try:
                    body = json.loads(msg.data)
                    if body.get("type") == "mute":
                        s.mic_muted = bool(body.get("muted"))
                except Exception:
                    pass
            elif msg.type in (web.WSMsgType.CLOSE, web.WSMsgType.ERROR):
                break
    finally:
        s.mic_ws_clients.discard(ws)
    return ws


async def handle_status(request):
    token = request["user_token"]
    if not API_ID or not API_HASH:
        return web.json_response({"configured": False, "connected": False, "error": "Telegram is not configured on the server (missing TELEGRAM_API_ID/TELEGRAM_API_HASH)."})
    s = await get_session(token)
    row = get_db_row(token)
    if not row or not row[1]:
        return web.json_response({"configured": True, "connected": False})
    try:
        client = await s.ensure_client()
        if not await client.is_user_authorized():
            return web.json_response({"configured": True, "connected": False})
        me = await client.get_me()
        if not s.calls_started:
            async def _warm():
                try:
                    await s.ensure_calls()
                except Exception as ce:
                    s.calls_error = str(ce)[:200]
                    log.warning("PyTgCalls warmup failed: %s", ce)
            asyncio.create_task(_warm())
        return web.json_response({"configured": True, "connected": True, "callsReady": bool(s.calls_started), "callsError": s.calls_error, "account": normalize_user(me)})
    except Exception as e:
        log.warning("status error: %s", e)
        return web.json_response({"configured": True, "connected": False, "error": friendly_error(e)})


async def handle_send_code(request):
    if not API_ID or not API_HASH:
        return json_error("Telegram is not configured on the server (missing TELEGRAM_API_ID/TELEGRAM_API_HASH).", 503)
    b = await body_json(request)
    phone = clean_phone(b.get("phone"))
    if not valid_phone(phone):
        return json_error("Enter your phone number with country code (for example +234...).")
    token = request["user_token"]
    s = await get_session(token)
    try:
        await s.disconnect_all()
        client = TelegramClient(StringSession(""), API_ID, API_HASH, connection_retries=3)
        await asyncio.wait_for(client.connect(), timeout=30)
        s.client = client
        sent = await client.send_code_request(phone)
        s.phone = phone
        s.phone_code_hash = sent.phone_code_hash
        save_db_patch(token, session=client.session.save(), phone=phone, phone_code_hash=sent.phone_code_hash)
        is_app = isinstance(sent.type, types.auth.SentCodeTypeApp)
        return web.json_response({"ok": True, "phone": phone, "isCodeViaApp": is_app})
    except Exception as e:
        log.warning("send-code error: %s", e)
        return json_error(friendly_error(e, "Failed to send Telegram code."))


async def handle_sign_in(request):
    if not API_ID or not API_HASH:
        return json_error("Telegram is not configured on the server (missing TELEGRAM_API_ID/TELEGRAM_API_HASH).", 503)
    b = await body_json(request)
    phone = clean_phone(b.get("phone"))
    code = str(b.get("code") or "").strip()
    password = str(b.get("password") or "")
    if not valid_phone(phone) or (not code and not password):
        return json_error("Enter your international phone number and Telegram code.")
    token = request["user_token"]
    s = await get_session(token)
    try:
        client = await s.ensure_client()
        row = get_db_row(token)
        phone_hash = s.phone_code_hash or (row[3] if row else "") or None
        if password:
            await client.sign_in(password=password)
        else:
            try:
                await client.sign_in(phone=phone, code=code, phone_code_hash=phone_hash)
            except errors.SessionPasswordNeededError:
                save_db_patch(token, session=client.session.save(), phone=phone, phone_code_hash=phone_hash or "")
                return web.json_response({"error": "2FA password required.", "passwordRequired": True}, status=401)
        me = await client.get_me()
        await s.persist_session(phone=phone, phone_code_hash="")
        try:
            await asyncio.wait_for(s.ensure_calls(), timeout=30)
        except Exception as ce:
            log.warning("PyTgCalls start warning: %s", ce)
        return web.json_response({"ok": True, "connected": True, "account": normalize_user(me)})
    except Exception as e:
        log.warning("sign-in error: %s", e)
        return json_error(friendly_error(e, "Failed to sign in to Telegram."))


async def handle_logout(request):
    token = request["user_token"]
    s = await get_session(token)
    try:
        await s.end_p2p_call("logout")
        if s.client and s.client.is_connected() and await s.client.is_user_authorized():
            try:
                await s.client.log_out()
            except Exception:
                pass
    finally:
        await s.disconnect_all()
        db_conn.execute("DELETE FROM telegram_py_sessions WHERE token = ?", (token,))
        db_conn.commit()
    return web.json_response({"ok": True})


async def handle_chats(request):
    s = await get_session(request["user_token"])
    try:
        client = await s.ensure_client()
        if not await client.is_user_authorized():
            return json_error("Telegram not connected.", 401)
        me = await client.get_me()
        dialogs = await client.get_dialogs(limit=50)
        chats = []
        for d in dialogs:
            entity = d.entity
            if not d.is_user or entity is None:
                continue
            if getattr(entity, "bot", False) or int(entity.id) == int(me.id):
                continue
            last = d.message
            last_text = ""
            if last is not None:
                last_text = str(last.message or ("Attachment" if getattr(last, "media", None) else ""))
            last_ts = 0
            if last is not None and last.date:
                last_ts = int(last.date.timestamp() * 1000)
            elif d.date:
                last_ts = int(d.date.timestamp() * 1000)
            item = normalize_user(entity)
            item.update({
                "name": d.name or item["name"],
                "unreadCount": int(d.unread_count or 0),
                "lastMessage": last_text,
                "lastDate": last_ts,
                "lastOut": bool(last.out) if last is not None else False,
            })
            chats.append(item)
        chats.sort(key=lambda c: c["lastDate"], reverse=True)
        return web.json_response({"ok": True, "chats": chats})
    except Exception as e:
        return json_error(friendly_error(e, "Failed to load Telegram chats."))


async def handle_messages(request):
    s = await get_session(request["user_token"])
    try:
        client = await s.ensure_client()
        if not await client.is_user_authorized():
            return json_error("Telegram not connected.", 401)
        chat_id = request.query.get("chatId", "").strip()
        access_hash = request.query.get("accessHash", "").strip()
        if not chat_id:
            return json_error("Chat is required.")
        peer = await resolve_input_peer(client, chat_id, access_hash)
        raw = await client.get_messages(peer, limit=40)
        msgs = []
        for m in raw:
            if m is None:
                continue
            ts = int(m.date.timestamp() * 1000) if m.date else 0
            msgs.append({"id": int(m.id), "out": bool(m.out), "text": str(m.message or ("Attachment" if m.media else "")), "date": ts})
        msgs.sort(key=lambda m: m["id"])
        return web.json_response({"ok": True, "messages": msgs})
    except Exception as e:
        return json_error(friendly_error(e, "Failed to load chat messages."))


async def handle_send_message(request):
    s = await get_session(request["user_token"])
    try:
        client = await s.ensure_client()
        if not await client.is_user_authorized():
            return json_error("Telegram not connected.", 401)
        b = await body_json(request)
        to_id = str(b.get("toId") or "").strip()
        access_hash = str(b.get("accessHash") or "").strip()
        message = str(b.get("message") or "").strip()
        if not to_id or not message:
            return json_error("Message cannot be empty.")
        peer = await resolve_input_peer(client, to_id, access_hash)
        await client.send_message(peer, message[:4000])
        return web.json_response({"ok": True})
    except Exception as e:
        return json_error(friendly_error(e, "Failed to send Telegram message."))


async def handle_call_start(request):
    s = await get_session(request["user_token"])
    b = await body_json(request)
    chat_id = str(b.get("chatId") or b.get("toId") or "").strip()
    access_hash = str(b.get("accessHash") or "").strip()
    image_data = b.get("imageData") or ""
    if not chat_id:
        return json_error("Pick a contact to call.")
    try:
        result = await s.start_p2p_call(chat_id, access_hash, image_data)
        return web.json_response(result)
    except Exception as e:
        log.exception("call/start failed")
        fallback_msg = f"{type(e).__name__}: Could not start Telegram call" if not str(e).strip() else str(e).strip()
        return json_error(friendly_error(e, fallback_msg)[:240], 400)


async def handle_call_frame(request):
    s = await get_session(request["user_token"])
    raw = await request.read()
    if raw and len(raw) <= 4 * 1024 * 1024:
        s.latest_jpeg = raw
    return web.json_response({"ok": True})


async def handle_call_end(request):
    s = await get_session(request["user_token"])
    b = await body_json(request)
    return web.json_response(await s.end_p2p_call(b.get("reason") or "api_end"))


async def handle_remote_frame(request):
    s = await get_session(request["user_token"])
    s._last_remote_poll = time.monotonic()
    if not s.remote_jpeg:
        return web.Response(status=204)
    return web.Response(body=s.remote_jpeg, content_type="image/jpeg", headers={"Cache-Control": "no-store"})


async def handle_call_status(request):
    s = await get_session(request["user_token"])
    return web.json_response({
        "ok": True,
        "call": s.call_state,
        "audio": {
            "wsClients": len(s.mic_ws_clients),
            "micQueueFrames": len(s.mic_queue),
            "micMuted": bool(s.mic_muted),
        },
    })


def build_app():
    app = web.Application(client_max_size=40 * 1024 * 1024, middlewares=[auth_mw])
    app.router.add_get("/internal/health", handle_health)
    app.router.add_get("/internal/status", handle_status)
    app.router.add_post("/internal/send-code", handle_send_code)
    app.router.add_post("/internal/sign-in", handle_sign_in)
    app.router.add_post("/internal/logout", handle_logout)
    app.router.add_get("/internal/chats", handle_chats)
    app.router.add_get("/internal/messages", handle_messages)
    app.router.add_post("/internal/send-message", handle_send_message)
    app.router.add_post("/internal/send-invite", handle_send_message)
    app.router.add_post("/internal/call/frame", handle_call_frame)
    app.router.add_post("/internal/call/start", handle_call_start)
    app.router.add_post("/internal/call/end", handle_call_end)
    app.router.add_get("/internal/call/status", handle_call_status)
    app.router.add_get("/internal/remote-frame", handle_remote_frame)
    app.router.add_get("/internal/call-audio", handle_call_audio_ws)

    async def on_shutdown(app):
        for s in list(sessions.values()):
            try:
                await s.end_p2p_call("sidecar_shutdown")
                await s.disconnect_all()
            except Exception:
                pass

    app.on_shutdown.append(on_shutdown)
    return app


def parent_alive(pid):
    if not pid:
        return True
    try:
        if os.name == "nt":
            import ctypes
            handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            code = ctypes.c_ulong()
            ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
            ctypes.windll.kernel32.CloseHandle(handle)
            return bool(ok) and code.value == 259
        os.kill(pid, 0)
        return True
    except Exception:
        return False


async def parent_watchdog():
    pid = int(os.environ.get("TELEGRAM_SIDECAR_PARENT_PID") or 0)
    if not pid:
        return
    await asyncio.sleep(20)
    while True:
        if not parent_alive(pid):
            log.info("Parent backend exited; stopping Telegram sidecar.")
            os._exit(0)
        await asyncio.sleep(5)


async def start_background(app):
    app["watchdog_task"] = asyncio.create_task(parent_watchdog())


async def stop_background(app):
    task = app.get("watchdog_task")
    if task:
        task.cancel()


if __name__ == "__main__":
    application = build_app()
    application.on_startup.append(start_background)
    application.on_cleanup.append(stop_background)
    # Disable per-request access logging: frame pushes (~15/s) and remote-frame/health
    # polls were writing dozens of lines/sec to disk and adding overhead to the hot path.
    web.run_app(application, host="127.0.0.1", port=PORT, print=None, access_log=None)
