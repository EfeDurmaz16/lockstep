# Reviewed adapter: maps Harbor operationIds onto the hand-written harbor_py SDK.
from harbor_py import Harbor


class HarborPyAdapter:
    def __init__(self, base_url, token=None):
        self.c = Harbor(token or "", base_url)

    def listCustomers(self, query=None):
        return self.c.customers.list()

    def createCustomer(self, body=None):
        return self.c.customers.create(**(body or {}))

    def getCustomer(self, id, query=None):
        return self.c.customers.get(id)

    def updateCustomer(self, id, body=None):
        return self.c.customers.update(id, **(body or {}))

    def listOrders(self, query=None):
        return self.c.orders.list(**(query or {}))

    def createOrder(self, body=None):
        return self.c.orders.create(**(body or {}))

    def getOrder(self, id, query=None):
        return self.c.orders.get(id)

    def createShipment(self, body=None):
        return self.c.shipments.create(**(body or {}))
