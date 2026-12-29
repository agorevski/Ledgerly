"""What gather.py saves for each symbol in the cache folder, and publish.py reads back."""
from __future__ import annotations

from typing import Any, Literal, NotRequired, TypedDict


class Part(TypedDict):
    """A sentence of the note. With `about`, it is left out once all of those fields come from somewhere else."""
    text: str
    about: list[str]


class Draft(TypedDict):
    """The row as gather.py found it, in the form of table.py."""
    symbol: str
    name: str
    fetchedOn: str
    data_source: list[str]
    weights: dict[str, dict[str, float]]
    asOf: NotRequired[str]
    sourceUrl: NotRequired[str]
    basis: NotRequired[str | None]
    expenseRatio: NotRequired[float | None]
    companies: NotRequired[dict[str, float]]


class Gathered(TypedDict):
    kind: Literal['fund', 'company', 'unknown']
    status: Literal['draft', 'needs-source', 'existing-is-newer']
    draft: Draft
    note: list[Part]
    # Where each field that is not from the main document came from.
    given: dict[str, str]
    # What is still open, by field, and why.
    questions: dict[str, str]
    # What a reader needs to answer the questions.
    evidence: dict[str, Any]
    # Answers of the existing row that were kept.
    kept: NotRequired[list[str]]
