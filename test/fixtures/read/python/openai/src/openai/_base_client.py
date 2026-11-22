# Excerpt of openai/openai-python at f56a67f1f0c844135261ece304a90d2ec2571d4b, Apache-2.0 license.
# src/openai/_base_client.py lines 251 and 266-277: a page method whose name starts with _get.
class BasePage(GenericModel, Generic[_T]):
    def has_next_page(self) -> bool:
        items = self._get_page_items()
        # Preserve support for custom pages returning non-list iterables.
        if not items:  # ty: ignore[truthiness-test-of-iterable]
            return False
        return self.next_page_info() is not None

    def next_page_info(self) -> Optional[PageInfo]: ...

    # Concrete page subclasses supply the items; preserve the existing base-class behavior.
    def _get_page_items(self) -> Iterable[_T]:  # ty: ignore[empty-body]
        ...
