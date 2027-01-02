#!/usr/bin/env python3
"""Publica a Edge Function pdv-api no Supabase real.

O pacote leva o wrapper + api/*.ts (sem package.json: com ele o Deno procura node_modules e quebra). Dois ajustes só
no pacote enviado (repo fica Node-compatible):
- import relativo .js -> .ts (Deno da Edge não resolve .js p/ .ts);
- 'node-forge' -> 'npm:node-forge@1.7.0/lib/index.js' (specifier pelado não
  resolve no Deno; era isso que derrubava a rota /api/nfse com 503
  em 02/01/2027, travando a aba Notas e a exclusão de OS).
"""
import json
import pathlib
import sys
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ROOT = pathlib.Path(__file__).resolve().parent.parent
files = [ROOT / "supabase/functions/pdv-api/index.ts"] + sorted((ROOT / "api").rglob("*.ts"))
boundary = uuid.uuid4().hex
metadata = json.dumps({"name": "pdv-api", "entrypoint_path": "supabase/functions/pdv-api/index.ts", "verify_jwt": False})
parts = [f"--{boundary}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n{metadata}\r\n".encode()]
for f in files:
    rel = f.relative_to(ROOT).as_posix()
    conteudo = f.read_bytes()
    if rel.startswith("api/"):
        conteudo = conteudo.replace(b".js'", b".ts'").replace(b'.js"', b'.ts"')
        conteudo = conteudo.replace(b"from 'node-forge'", b"from 'npm:node-forge@1.7.0/lib/index.js'")
        conteudo = conteudo.replace(b"from '@simplewebauthn/server'", b"from 'npm:@simplewebauthn/server@14.2.1'")
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{rel}\"\r\nContent-Type: application/typescript\r\n\r\n".encode() + conteudo + b"\r\n")
parts.append(f"--{boundary}--\r\n".encode())
req = urllib.request.Request(
    "https://api.supabase.com/v1/projects/lsfilgvjrmtbtwychexy/functions/deploy?slug=pdv-api",
    data=b"".join(parts), method="POST",
    headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
add_surrogate_to_request(req, "custom.supabase", allowed_hosts=["api.supabase.com"])
try:
    with urllib.request.urlopen(req, timeout=180) as r:
        d = read_json_response(r)
        print(r.status, {k: d.get(k) for k in ("slug", "status", "version", "verify_jwt")})
except urllib.error.HTTPError as e:
    print(e.code, e.read().decode("utf-8", "replace")[:2000])
    raise SystemExit(1)
