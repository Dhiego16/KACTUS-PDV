#!/usr/bin/env python3
"""Sobe dist/ como Workers Assets do PDV de produção.

Fluxo oficial: assets-upload-session -> upload dos buckets ->
PUT do script com assets.jwt + mesmo worker.js de hoje.
Tokens de upload ficam só na memória do processo.
"""
import base64
import hashlib
import json
import mimetypes
import os
import re
import sys
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ACCT = "231db8b501549c83deee5cbe10a27683"
SCRIPT = os.environ.get("PDV_WORKER_SCRIPT", "kactus-pdv")
BASE = "https://api.cloudflare.com/client/v4"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")


def call(method, path, body=None, raw=None, content_type="application/json", bearer=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": content_type})
    if bearer:
        req.add_header("Authorization", f"Bearer {bearer}")
    else:
        add_surrogate_to_request(req, "custom.cloudflare", allowed_hosts=["api.cloudflare.com"])
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.status, read_json_response(r)
    except urllib.error.HTTPError as e:
        txt = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(txt)
        except json.JSONDecodeError:
            return e.code, {"raw": txt[:1000]}


def conferir_chave_publica():
    """Barra build com chave pública truncada/ausente (01/01/2027 o
    bundle subiu só com "sb_publishable_" e a sincronização quebrou
    com "Invalid API key" em todos os aparelhos). Não imprime a chave."""
    achou_url = False
    for root, _dirs, names in os.walk(DIST):
        for name in names:
            if not name.endswith(".js"):
                continue
            texto = open(os.path.join(root, name), encoding="utf-8", errors="ignore").read()
            if "supabase.co" in texto:
                achou_url = True
            for chave in re.findall(r'VITE_SUPABASE_(?:ANON|PUBLISHABLE)_KEY:"([^"]*)"', texto):
                if re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]{20,}", chave):
                    return True
                partes = chave.split(".")
                if len(partes) == 3 and all(re.fullmatch(r"[A-Za-z0-9_-]{10,}", p) for p in partes):
                    return True
                print(f"ERRO: chave pública do Supabase truncada/inválida no bundle ({len(chave)} caracteres). Build refeito com a chave inteira antes de publicar.")
                return False
    print("ERRO: chave pública do Supabase não encontrada no bundle" + ("" if achou_url else " (nem a URL)") + ".")
    return False


def main():
    if not conferir_chave_publica():
        return 1
    files = {}
    manifest = {}
    for root, _dirs, names in os.walk(DIST):
        for name in names:
            full = os.path.join(root, name)
            rel = "/" + os.path.relpath(full, DIST).replace(os.sep, "/")
            data = open(full, "rb").read()
            digest = hashlib.sha256(data).hexdigest()[:32]
            files[digest] = (rel, data)
            manifest[rel] = {"hash": digest, "size": len(data)}
    print(f"arquivos: {len(manifest)}")
    status, out = call("POST", f"/accounts/{ACCT}/workers/scripts/{SCRIPT}/assets-upload-session",
                       {"manifest": manifest})
    result = out.get("result") or {}
    print("session:", status, "buckets:", [len(b) for b in result.get("buckets") or []])
    if status >= 400 or not result.get("jwt"):
        print(json.dumps(out)[:1000]); return 1
    upload_jwt = result["jwt"]
    completion = upload_jwt
    for bucket in result.get("buckets") or []:
        boundary = uuid.uuid4().hex
        parts = []
        for digest in bucket:
            rel, data = files[digest]
            ctype = mimetypes.guess_type(rel)[0] or "application/octet-stream"
            parts.append(
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{digest}\"; filename=\"{digest}\"\r\n"
                f"Content-Type: {ctype}\r\n\r\n".encode()
                + base64.b64encode(data) + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        status, out = call("POST", f"/accounts/{ACCT}/workers/assets/upload?base64=true",
                           raw=b"".join(parts),
                           content_type=f"multipart/form-data; boundary={boundary}",
                           bearer=upload_jwt)
        result = out.get("result") or {}
        print("upload bucket:", status, "jwt:", bool(result.get("jwt")))
        if status >= 400:
            print(json.dumps(out)[:1000]); return 1
        if result.get("jwt"):
            completion = result["jwt"]
    worker_js = open(os.path.join(ROOT, "cloudflare", "worker.js"), "rb").read()
    metadata = {
        "main_module": "worker.js",
        "compatibility_date": "2026-12-31",
        "bindings": [{"name": "ASSETS", "type": "assets"}],
        "assets": {
            "jwt": completion,
            "config": {
                "html_handling": "auto-trailing-slash",
                "not_found_handling": "single-page-application",
                "run_worker_first": True,
            },
        },
    }
    boundary = uuid.uuid4().hex
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n".encode()
        + json.dumps(metadata).encode() + b"\r\n",
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"worker.js\"; filename=\"worker.js\"\r\nContent-Type: application/javascript+module\r\n\r\n".encode()
        + worker_js + b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ]
    status, out = call("PUT", f"/accounts/{ACCT}/workers/scripts/{SCRIPT}",
                       raw=b"".join(parts),
                       content_type=f"multipart/form-data; boundary={boundary}")
    result = out.get("result") or {}
    print("put script:", status, {k: result.get(k) for k in ("id", "etag", "has_assets", "modified_on")})
    if status >= 400:
        print(json.dumps(out)[:1000]); return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
