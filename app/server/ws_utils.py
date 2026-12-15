#!/usr/bin/env python3
"""Minimal pure-stdlib RFC 6455 WebSocket helpers for BaseHTTPRequestHandler."""

import base64
import hashlib
import json
import struct

WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

OPCODE_CONT = 0x0
OPCODE_TEXT = 0x1
OPCODE_BINARY = 0x2
OPCODE_CLOSE = 0x8
OPCODE_PING = 0x9
OPCODE_PONG = 0xA

MAX_FRAME_SIZE = 2 * 1024 * 1024  # 2MB


def is_websocket_upgrade(headers):
    upgrade = (headers.get("Upgrade") or "").strip().lower()
    key = (headers.get("Sec-WebSocket-Key") or "").strip()
    return upgrade == "websocket" and bool(key)


def accept_websocket(handler):
    """Complete RFC 6455 handshake on a BaseHTTPRequestHandler."""
    key = (handler.headers.get("Sec-WebSocket-Key") or "").strip()
    if not key:
        return False
    digest = hashlib.sha1((key + WS_MAGIC).encode("ascii")).digest()
    accept_val = base64.b64encode(digest).decode("ascii")

    response = (
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept_val}\r\n"
        "\r\n"
    ).encode("ascii")
    handler.connection.sendall(response)
    handler.close_connection = True
    return True


def _encode_frame(opcode, payload):
    if isinstance(payload, str):
        payload = payload.encode("utf-8")
    elif payload is None:
        payload = b""

    header = bytearray([0x80 | (opcode & 0x0F)])
    length = len(payload)
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    return bytes(header) + payload


def send_frame(sock, opcode, payload=b"", lock=None):
    frame = _encode_frame(opcode, payload)
    if lock is not None:
        with lock:
            sock.sendall(frame)
    else:
        sock.sendall(frame)


def send_json(sock, data, lock=None):
    text = json.dumps(data, ensure_ascii=False)
    send_frame(sock, OPCODE_TEXT, text.encode("utf-8"), lock=lock)


def send_close(sock, code=1000, lock=None):
    try:
        send_frame(sock, OPCODE_CLOSE, struct.pack("!H", code), lock=lock)
    except OSError:
        pass


def _recv_exact(sock, n):
    chunks = []
    remaining = n
    while remaining > 0:
        chunk = sock.recv(remaining)
        if not chunk:
            return None
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def read_message(sock, send_lock=None):
    """Read one complete WebSocket message (handling fragmentation & pings).

    Returns (opcode, bytes) or (None, None) on EOF/Close/Error.
    """
    fragments = []
    msg_opcode = None

    while True:
        hdr = _recv_exact(sock, 2)
        if not hdr:
            return None, None
        b0, b1 = hdr[0], hdr[1]
        fin = (b0 & 0x80) != 0
        opcode = b0 & 0x0F
        masked = (b1 & 0x80) != 0
        length = b1 & 0x7F

        if length == 126:
            ext = _recv_exact(sock, 2)
            if not ext:
                return None, None
            length = struct.unpack("!H", ext)[0]
        elif length == 127:
            ext = _recv_exact(sock, 8)
            if not ext:
                return None, None
            length = struct.unpack("!Q", ext)[0]

        if length > MAX_FRAME_SIZE:
            send_close(sock, 1009, lock=send_lock)
            return None, None

        mask_key = _recv_exact(sock, 4) if masked else None
        if masked and not mask_key:
            return None, None

        payload = _recv_exact(sock, length) if length > 0 else b""
        if payload is None:
            return None, None

        if masked and payload:
            payload = bytes(b ^ mask_key[i & 3] for i, b in enumerate(payload))

        if opcode == OPCODE_PING:
            try:
                send_frame(sock, OPCODE_PONG, payload, lock=send_lock)
            except OSError:
                return None, None
            continue

        if opcode == OPCODE_PONG:
            continue

        if opcode == OPCODE_CLOSE:
            send_close(sock, 1000, lock=send_lock)
            return None, None

        if opcode in (OPCODE_TEXT, OPCODE_BINARY):
            msg_opcode = opcode
            fragments = [payload]
        elif opcode == OPCODE_CONT:
            if msg_opcode is None:
                return None, None
            fragments.append(payload)
        else:
            return None, None

        if fin:
            return msg_opcode, b"".join(fragments)
