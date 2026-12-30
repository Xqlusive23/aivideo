import io
from PIL import Image

_ROTATIONS = {90: Image.Transpose.ROTATE_270, 180: Image.Transpose.ROTATE_180, 270: Image.Transpose.ROTATE_90}


def _luma(i):
    return max(0, min(255, round((i - 16) * 255 / 219)))


def _chroma(i):
    return max(0, min(255, round((i - 128) * 255 / 224) + 128))


LUMA_LUT = [_luma(i) for i in range(256)]
CHROMA_LUT = [_chroma(i) for i in range(256)]


def i420_to_jpeg(data, width, height, rotation=0, max_dim=480, quality=80):
    width, height = int(width), int(height)
    if width <= 0 or height <= 0 or width % 2 or height % 2:
        return b""
    y_size = width * height
    uv_size = y_size // 4
    if len(data) != y_size + 2 * uv_size:
        return b""
    y_plane = Image.frombytes("L", (width, height), data[:y_size])
    u_plane = Image.frombytes("L", (width // 2, height // 2), data[y_size:y_size + uv_size])
    v_plane = Image.frombytes("L", (width // 2, height // 2), data[y_size + uv_size:])
    # Downscale planes to thumbnail size first instead of upscaling chroma to full
    # resolution and shrinking RGB afterwards (much cheaper per frame).
    scale = min(1.0, float(max_dim) / max(width, height))
    tw = max(2, int(round(width * scale)))
    th = max(2, int(round(height * scale)))
    if (tw, th) != (width, height):
        y_plane = y_plane.resize((tw, th), Image.BILINEAR)
        u_plane = u_plane.resize((tw, th), Image.BILINEAR)
        v_plane = v_plane.resize((tw, th), Image.BILINEAR)
    image = Image.merge("YCbCr", (y_plane.point(LUMA_LUT), u_plane.point(CHROMA_LUT), v_plane.point(CHROMA_LUT)))
    transpose = _ROTATIONS.get(int(rotation or 0) % 360)
    if transpose:
        image = image.transpose(transpose)
    image = image.convert("RGB")
    buf = io.BytesIO()
    image.save(buf, format="JPEG", quality=quality)
    return buf.getvalue()
