def list_minimal(client):
    # snippet-start:[widgets.list#minimal]
    page = client.widgets.list(per_page=25)
    # snippet-end:[widgets.list#minimal]
    return page


def get_minimal(client):
    # snippet-start:[widgets.get#minimal]
    widget = client.widgets.get("wid_123")
    # snippet-end:[widgets.get#minimal]
    return widget


def refund_minimal(client):
    # snippet-start:[widgets.refund#minimal]
    refund = client.widgets.refund("wid_123", amount=250)
    # snippet-end:[widgets.refund#minimal]
    return refund


def delete_minimal(client):
    # snippet-start:[widgets.delete#minimal]
    client.widgets.delete("wid_123")
    # snippet-end:[widgets.delete#minimal]


EXAMPLES = {"widgets.list#minimal": list_minimal, "widgets.get#minimal": get_minimal, "widgets.refund#minimal": refund_minimal, "widgets.delete#minimal": delete_minimal}
