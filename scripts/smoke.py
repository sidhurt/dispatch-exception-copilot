"""Walk the demo's main path through the web server, the way a visitor would.

    python scripts/smoke.py http://127.0.0.1:8080
"""
import json
import sys
import urllib.error
import urllib.request

base = sys.argv[1].rstrip("/")


def call(method, path, body=None, user="s.patel"):
    req = urllib.request.Request(base + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"x-user": user, **({"content-type": "application/json"} if body is not None else {})})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def ok(method, path, body=None):
    status, raw = call(method, path, body)
    assert status == 200, f"{method} {path} -> {status}: {raw[:300]}"
    return json.loads(raw)


status, page = call("GET", "/")
assert status == 200 and b"Dispatch exceptions" in page

# The ERP saves the goods issue, but drops the reply.
ok("POST", "/sim/reset", {"fixtures": ["base", "demo-delivery-80060-ready"]})
ok("PUT", "/sim/chaos", {"rules": [{"kind": "timeout_after_commit", "action": "PostGoodsIssue", "times": 1}]})
case = ok("POST", "/api/cases", {"subject": {"type": "OutboundDelivery", "id": "80060"}, "symptom": "Can it go?"})
assert case["proposal"]["action"] == "post_goods_issue", case["proposal"]
result = ok("POST", f"/api/proposals/{case['proposal']['proposalId']}/approve")["proposal"]
assert result["status"] == "DONE" and result["execution"]["reconciled"] is True, result

# The ERP itself must not be reachable from outside.
for path in ("/odata/Customers", "/sim/events", "/sim/customers/C1001"):
    _, raw = call("GET", path)
    assert b"creditLimit" not in raw and b"eventType" not in raw, f"{path} is exposed"

print("ok: diagnosed, approved, and posted once after a lost reply")
