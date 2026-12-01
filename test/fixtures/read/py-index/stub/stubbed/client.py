# Written for test/read-py-index.test.ts (no upstream repository or sha; this repository's license): a module with a stub next to it.
class Client:
    def send(self, *args, **kwargs):
        return self._post("/send", *args, **kwargs)
