"""Tiny fixture for repository-graph tests."""


def apply_tax(amount: float) -> float:
    return round(amount * 1.18, 2)


def order_total(amount: float) -> float:
    return apply_tax(amount) + 5


def legacy_round(amount: float) -> float:
    return round(amount)
