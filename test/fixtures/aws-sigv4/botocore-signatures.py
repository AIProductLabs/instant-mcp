"""Signs the cases of special-characters.json with botocore and writes the
signatures back. See README.md. The tests only read the result."""

import datetime
import hashlib
import json
import pathlib
from unittest import mock
from urllib.parse import quote

import botocore
import botocore.auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials

FILE = pathlib.Path(__file__).with_name("special-characters.json")
data = json.loads(FILE.read_text(encoding="utf-8"))
now = datetime.datetime.strptime(data["time"], "%Y-%m-%dT%H:%M:%SZ")

for case in data["cases"]:
    s3 = case["service"] == "s3"
    # What Instant MCP sends: encodeURIComponent, and "'". Botocore encodes
    # that again, but for S3, where it sends and signs its own encoding.
    path = quote(case["key"], safe="~" if s3 else "!*()~")
    body = case.get("body", "").encode()
    # Botocore adds this header for S3 only. Instant MCP sends it to all.
    headers = {"X-Amz-Content-SHA256": hashlib.sha256(body).hexdigest()}
    if "contentType" in case:
        headers["Content-Type"] = case["contentType"]
    request = AWSRequest(
        method="POST" if "body" in case else "GET",
        url=f"{data['baseUrl']}/items/{path}",
        params=case.get("query"),
        data=body,
        headers=headers,
    )
    signer = botocore.auth.S3SigV4Auth if s3 else botocore.auth.SigV4Auth
    keys = Credentials(
        data["accessKeyId"], data["secretAccessKey"], case.get("sessionToken")
    )
    with mock.patch("botocore.auth.get_current_datetime", return_value=now):
        signer(keys, case["service"], data["region"]).add_auth(request)
    case["authorization"] = request.headers["Authorization"]

data["signedBy"] = f"botocore {botocore.__version__}"
FILE.write_text(
    json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
)
