"""Put the mock ERP into a scenario's starting state.

A scenario starts either from a fixture file (`seed:`) or from a short `setup:` block, which this
module plays out through the ERP's own /sim endpoints, so the history looks like a real one:

    setup:
      stage: weighed          # ordered | delivered | picked | assigned | loading | weighed | posted | billed
      customer: C1001         # everything else is optional; defaults below
      netT: 29.62
      notes: "..."
      lockedBy: M.FERREIRA    # lock the delivery at the end
      customerStop: true      # finance stops the customer at the end
      reversed: true          # post, then reverse the goods issue

After a reset the ERP's numbers are predictable: order 10000500, delivery 80500, shipment 50500,
goods issue 4900000500.
"""
from __future__ import annotations

from typing import Callable

Http = Callable[..., tuple[int, dict]]

ORDER, DELIVERY, SHIPMENT, GOODS_ISSUE = "10000500", "80500", "50500", "4900000500"
STAGES = ["ordered", "delivered", "picked", "assigned", "loading", "weighed", "posted", "billed"]
MATERIALS = {  # material -> storage location, batch
    "OPC53-BAG": ("FG01", "B2610-0141"),
    "PPC-BAG": ("FG01", "B2610-0142"),
    "OPC53-BULK": ("SL01", "B2610-0150"),
    "PPC-BULK": ("SL01", "B2610-0151"),  # the books hold only 18 t of this one
}
DEFAULTS = {
    "stage": "weighed", "customer": "C1001", "material": "OPC53-BAG", "plannedT": 30, "netT": None, "truck": "TRK-014",
    "orderValue": 3000, "notes": "", "lockedBy": None, "customerStop": False, "reversed": False, "date": "2026-10-06",
}


def build(http: Http, erp: str, setup: dict) -> None:
    unknown = set(setup) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"unknown setup keys: {sorted(unknown)}")
    s = {**DEFAULTS, **setup}
    reached = STAGES.index(s["stage"])
    at_least = lambda stage: reached >= STAGES.index(stage)  # noqa: E731

    def call(method: str, path: str, body: dict | None = None, headers: dict | None = None) -> dict:
        status, answer = http(method, f"{erp}{path}", {} if body is None and method == "POST" else body, headers=headers)
        if status != 200:
            raise RuntimeError(f"{method} {path} -> {status}: {answer}")
        return answer

    def act(record: str, action: str, body: dict, user: str) -> dict:
        version = call("GET", f"/odata/{record}")["@odata.etag"]
        return call("POST", f"/odata/{record}/{action}", body, {"If-Match": version, "X-User": user})

    delivery = f"OutboundDeliveries('{DELIVERY}')"
    material, planned = s["material"], s["plannedT"]
    call("POST", "/sim/salesorders", {
        "customerId": s["customer"], "plantId": "KC01", "orderValue": s["orderValue"], "requestedDate": s["date"],
        "items": [{"itemNo": 10, "materialId": material, "quantityT": planned}],
    })
    if at_least("delivered"):
        sloc, batch = MATERIALS[material]
        call("POST", "/sim/deliveries", {
            "salesOrderId": ORDER, "notes": s["notes"],
            "items": [{"itemNo": 10, "materialId": material, "slocId": sloc, "batchId": batch, "plannedQtyT": planned}],
        })
    if at_least("picked"):
        call("POST", f"/sim/deliveries/{DELIVERY}/pick")
    if at_least("assigned"):
        act(f"Shipments('{SHIPMENT}')", "AssignTruck", {"truckId": s["truck"]}, "d.jones")
    if at_least("loading"):
        for event in ({"type": "GATE_IN"}, {"type": "TARE", "weightT": 15}, {"type": "LOADING"}):
            call("POST", f"/sim/shipments/{SHIPMENT}/events", event)
    if at_least("weighed"):
        gross = round(15 + (s["netT"] if s["netT"] is not None else planned), 3)
        call("POST", f"/sim/shipments/{SHIPMENT}/events", {"type": "GROSS", "weightT": gross})
    if at_least("posted"):
        act(delivery, "PostGoodsIssue", {"postingDate": s["date"]}, "s.patel")
    if s["reversed"]:
        act(delivery, "ReverseGoodsIssue", {"goodsMovementId": GOODS_ISSUE, "postingDate": s["date"], "reason": "Posted against the wrong truck."}, "m.osei")
    if at_least("billed"):
        call("POST", f"/sim/deliveries/{DELIVERY}/bill")
    if s["customerStop"]:
        call("PATCH", f"/sim/customers/{s['customer']}", {"creditStatus": "BLOCKED"})
    if s["lockedBy"]:
        on_delivery = at_least("delivered")
        call("POST", "/sim/locks", {
            "documentType": "OutboundDelivery" if on_delivery else "SalesOrder",
            "documentId": DELIVERY if on_delivery else ORDER, "lockedBy": s["lockedBy"],
        })
