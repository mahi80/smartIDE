from shop import order_total


def test_order_total() -> None:
    assert order_total(100) == 123
