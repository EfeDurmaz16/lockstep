# Synthetic fixture (no third-party code): the rest of the package sends through a route table
# keyed at run time. Every send here is a request site whose verb and path a static reader cannot
# follow, so the package as a whole is not read well enough to call anything missing.
_ROUTES = {}


class Table:
    def __init__(self, session, base_url):
        self._session = session
        self._base = base_url

    def create(self, payload):
        route = _ROUTES["create"]
        return self._session.request(route[0], self._base + route[1], json=payload)

    def update(self, key, payload):
        route = _ROUTES["update"]
        return self._session.request(route[0], self._base + route[1].format(key), json=payload)

    def remove(self, key):
        route = _ROUTES["remove"]
        return self._session.request(route[0], self._base + route[1].format(key))

    def attach(self, key, payload):
        route = _ROUTES["attach"]
        return self._session.request(route[0], self._base + route[1].format(key), json=payload)

    def login(self, payload):
        route = _ROUTES["login"]
        return self._session.request(route[0], self._base + route[1], json=payload)
