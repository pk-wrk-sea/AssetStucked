"""Protect imported backups at rest with Windows user-scoped DPAPI."""
import ctypes as ct
from ctypes import wintypes
import json

MAGIC = b"NodeLedger-DPAPI-1\n"


class Blob(ct.Structure):
    _fields_ = [("size",wintypes.DWORD), ("data",ct.c_void_p)]


def transform(data, decrypt=False):
    crypto = ct.WinDLL("crypt32", use_last_error=True)
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    call = crypto.CryptUnprotectData if decrypt else crypto.CryptProtectData
    call.argtypes = [ct.POINTER(Blob),ct.c_void_p,ct.c_void_p,ct.c_void_p,ct.c_void_p,wintypes.DWORD,ct.POINTER(Blob)]
    call.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = [ct.c_void_p]
    kernel.LocalFree.restype = ct.c_void_p
    buffer = ct.create_string_buffer(data)
    src = Blob(len(data),ct.addressof(buffer))
    dst = Blob()
    try:
        if not call(ct.byref(src), None, None, None, None, 1, ct.byref(dst)):
            raise ValueError("Windows could not protect or open this backup for the current user.")
        return ct.string_at(dst.data,dst.size)
    finally:
        ct.memset(src.data,0,src.size)
        if dst.data:
            ct.memset(dst.data,0,dst.size)
            kernel.LocalFree(dst.data)


def encode_import(capture):
    return MAGIC + transform(json.dumps(capture,ensure_ascii=False,separators=(",",":")).encode())


def read_saved(path):
    data=path.read_bytes()
    if data.startswith(MAGIC):
        data=transform(data[len(MAGIC):],True)
    return json.loads(data.decode("utf-8"))
