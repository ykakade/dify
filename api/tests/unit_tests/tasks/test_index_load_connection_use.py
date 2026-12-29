"""Index loads must not keep a pooled database connection while they wait on other systems."""

from collections.abc import Callable, Generator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import override
from uuid import uuid4

import pytest
from sqlalchemy import Engine, event, select
from sqlalchemy.orm import Session, sessionmaker

from core.rag.datasource.keyword.jieba import jieba as jieba_module
from core.rag.datasource.vdb import vector_factory as vector_factory_module
from core.rag.datasource.vdb.vector_base import BaseVector
from core.rag.datasource.vdb.vector_factory import AbstractVectorFactory
from core.rag.datasource.vdb.vector_type import VectorType
from core.rag.embedding.embedding_base import Embeddings
from core.rag.index_processor.constant.index_type import IndexStructureType, IndexTechniqueType
from core.rag.models.document import Document as RagDocument
from enums.creator import CreatorUserRole
from extensions.storage.storage_type import StorageType
from libs.datetime_utils import naive_utc_now
from models.dataset import ChildChunk, Dataset, DatasetProcessRule, Document, DocumentSegment, SegmentAttachmentBinding
from models.enums import DataSourceType, DocumentCreatedFrom, IndexingStatus, ProcessRuleMode, SegmentStatus
from models.model import UploadFile
from services.knowledge.summaries.adapters import SummaryIndexAdapter
from tasks import add_document_to_index_task as add_document_module
from tasks import enable_segments_to_index_task as enable_segments_module
from tasks.add_document_to_index_task import add_document_to_index_task
from tasks.create_segment_to_index_task import create_segment_to_index_task
from tasks.deal_dataset_index_update_task import deal_dataset_index_update_task
from tasks.deal_dataset_vector_index_task import deal_dataset_vector_index_task
from tasks.enable_segment_to_index_task import enable_segment_to_index_task
from tasks.enable_segments_to_index_task import enable_segments_to_index_task
from tests.helpers.unit.config_override import apply_config_overrides


@dataclass
class ConnectionUse:
    """Record how many pooled connections are checked out when a slow external step starts."""

    checked_out: int = 0
    steps: list[tuple[str, int]] = field(default_factory=list)

    def record(self, step: str) -> None:
        self.steps.append((step, self.checked_out))


@pytest.fixture
def connection_use(sqlite_engine: Engine) -> Generator[ConnectionUse]:
    use = ConnectionUse()

    def checkout(*_args: object) -> None:
        use.checked_out += 1

    def checkin(*_args: object) -> None:
        use.checked_out -= 1

    event.listen(sqlite_engine, "checkout", checkout)
    event.listen(sqlite_engine, "checkin", checkin)
    try:
        yield use
    finally:
        event.remove(sqlite_engine, "checkout", checkout)
        event.remove(sqlite_engine, "checkin", checkin)


class RecordingEmbeddings(Embeddings):
    def __init__(self, use: ConnectionUse, error: str | None = None) -> None:
        self._use = use
        self._error = error

    @override
    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self._use.record("embed")
        if self._error is not None:
            raise RuntimeError(self._error)
        return [[1.0, 0.0] for _ in texts]

    @override
    def embed_multimodal_documents(self, multimodel_documents: Sequence[Mapping[str, str]]) -> list[list[float]]:
        self._use.record("embed attachment")
        return [[0.0, 1.0] for _ in multimodel_documents]

    @override
    def embed_query(self, text: str) -> list[float]:
        raise AssertionError("indexing must not embed queries")

    @override
    def embed_multimodal_query(self, multimodel_document: Mapping[str, str]) -> list[float]:
        raise AssertionError("indexing must not embed queries")


class RecordingVector(BaseVector):
    """An in-memory vector store that records each write."""

    def __init__(self, use: ConnectionUse, stored: dict[str, str]) -> None:
        super().__init__("collection")
        self._use = use
        self._stored = stored

    @override
    def get_type(self) -> str:
        return VectorType.QDRANT

    @override
    def create(self, texts: list[RagDocument], embeddings: list[list[float]], **kwargs: object) -> None:
        self._use.record("write vectors")
        self._stored.update({text.metadata["doc_id"]: text.page_content for text in texts})

    @override
    def add_texts(self, documents: list[RagDocument], embeddings: list[list[float]], **kwargs: object) -> None:
        self.create(documents, embeddings)

    @override
    def text_exists(self, id: str) -> bool:
        return id in self._stored

    @override
    def delete_by_ids(self, ids: list[str]) -> None:
        for vector_id in ids:
            self._stored.pop(vector_id, None)

    @override
    def delete_by_metadata_field(self, key: str, value: str) -> None:
        raise AssertionError("unexpected metadata delete")

    @override
    def search_by_vector(self, query_vector: list[float], **kwargs: object) -> list[RagDocument]:
        raise AssertionError("unexpected search")

    @override
    def search_by_full_text(self, query: str, **kwargs: object) -> list[RagDocument]:
        raise AssertionError("unexpected search")

    @override
    def delete(self) -> None:
        self._stored.clear()


@dataclass
class IndexedDataset:
    """Identifiers of one persisted dataset with one document, segment and optional attachment."""

    dataset_id: str
    document_id: str
    segment_id: str
    attachment_id: str | None


class Lease:
    def assert_owned(self) -> None:
        return None


class Locks:
    @contextmanager
    def hold(self, *_args: object, **_kwargs: object) -> Generator[Lease]:
        yield Lease()


@pytest.fixture
def stored_vectors(connection_use: ConnectionUse, monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    """Run the tasks with real processors, a recording model and a recording vector store."""
    stored: dict[str, str] = {}

    class Factory(AbstractVectorFactory):
        @override
        def init_vector(
            self, dataset: Dataset, attributes: list[str], embeddings: Embeddings, *, session: Session | None
        ) -> BaseVector:
            connection_use.record("open vector store")
            return RecordingVector(connection_use, stored)

    # The whitelist makes every backend lookup run a statement.
    apply_config_overrides(monkeypatch, VECTOR_STORE=VectorType.QDRANT, VECTOR_STORE_WHITELIST_ENABLE=True)
    monkeypatch.setattr(vector_factory_module, "get_vector_factory_class", lambda _type: Factory)
    use_embeddings(monkeypatch, RecordingEmbeddings(connection_use))
    monkeypatch.setattr(vector_factory_module.storage, "load_once", lambda _key: b"image")
    monkeypatch.setattr(SummaryIndexAdapter, "enable_summaries_for_segments", lambda **_kwargs: None)
    for module in (add_document_module, enable_segments_module):
        monkeypatch.setattr(module, "RedisKnowledgeIndexingLock", lambda **_kwargs: Locks())
    return stored


def use_embeddings(monkeypatch: pytest.MonkeyPatch, embeddings: Embeddings) -> None:
    monkeypatch.setattr(vector_factory_module, "_LazyEmbeddings", lambda _dataset: embeddings)


def persist_dataset(
    factory: sessionmaker[Session],
    *,
    doc_form: IndexStructureType = IndexStructureType.PARAGRAPH_INDEX,
    technique: IndexTechniqueType = IndexTechniqueType.HIGH_QUALITY,
    segment_status: SegmentStatus = SegmentStatus.COMPLETED,
    multimodal: bool = False,
) -> IndexedDataset:
    tenant_id, account_id = str(uuid4()), str(uuid4())
    dataset = Dataset(
        id=str(uuid4()),
        tenant_id=tenant_id,
        name="Dataset",
        data_source_type=DataSourceType.UPLOAD_FILE,
        indexing_technique=technique,
        created_by=account_id,
        is_multimodal=multimodal,
    )
    process_rule = DatasetProcessRule(
        dataset_id=dataset.id,
        mode=ProcessRuleMode.HIERARCHICAL,
        rules='{"parent_mode": "paragraph"}',
        created_by=account_id,
    )
    document = Document(
        id=str(uuid4()),
        tenant_id=tenant_id,
        dataset_id=dataset.id,
        position=1,
        data_source_type=DataSourceType.UPLOAD_FILE,
        batch="batch",
        name="Document",
        created_from=DocumentCreatedFrom.WEB,
        created_by=account_id,
        indexing_status=IndexingStatus.COMPLETED,
        doc_form=doc_form,
        dataset_process_rule_id=process_rule.id,
    )
    segment = DocumentSegment(
        tenant_id=tenant_id,
        dataset_id=dataset.id,
        document_id=document.id,
        position=1,
        content="parent text",
        word_count=2,
        tokens=2,
        created_by=account_id,
        index_node_id="segment-node",
        index_node_hash="segment-hash",
        status=segment_status,
    )
    child = ChildChunk(
        tenant_id=tenant_id,
        dataset_id=dataset.id,
        document_id=document.id,
        segment_id=segment.id,
        position=1,
        content="child text",
        word_count=2,
        created_by=account_id,
        index_node_id="child-node",
        index_node_hash="child-hash",
    )
    upload = UploadFile(
        tenant_id=tenant_id,
        storage_type=StorageType.LOCAL,
        key="image-key",
        name="image.png",
        size=5,
        extension="png",
        mime_type="image/png",
        created_by_role=CreatorUserRole.ACCOUNT,
        created_by=account_id,
        created_at=naive_utc_now(),
        used=True,
    )
    with factory.begin() as session:
        session.add_all([dataset, document, segment])
        if doc_form == IndexStructureType.PARENT_CHILD_INDEX:
            session.add_all([process_rule, child])
        if multimodal:
            session.add(upload)
            session.add(
                SegmentAttachmentBinding(
                    tenant_id=tenant_id,
                    dataset_id=dataset.id,
                    document_id=document.id,
                    segment_id=segment.id,
                    attachment_id=upload.id,
                )
            )
        return IndexedDataset(dataset.id, document.id, segment.id, upload.id if multimodal else None)


type RunTask = Callable[[IndexedDataset], object]


@pytest.mark.parametrize(
    ("run", "segment_status", "multimodal"),
    [
        pytest.param(
            lambda ids: add_document_to_index_task.run(ids.document_id),
            SegmentStatus.COMPLETED,
            True,
            id="add-document",
        ),
        pytest.param(
            lambda ids: enable_segment_to_index_task.run(ids.segment_id),
            SegmentStatus.COMPLETED,
            True,
            id="enable-segment",
        ),
        pytest.param(
            lambda ids: enable_segments_to_index_task.run([ids.segment_id], ids.dataset_id, ids.document_id),
            SegmentStatus.COMPLETED,
            True,
            id="enable-segments",
        ),
        # These two paths do not index attachments.
        pytest.param(
            lambda ids: create_segment_to_index_task.run(ids.segment_id),
            SegmentStatus.WAITING,
            False,
            id="create-segment",
        ),
        pytest.param(
            lambda ids: deal_dataset_vector_index_task.run(ids.dataset_id, "add"),
            SegmentStatus.COMPLETED,
            False,
            id="dataset-vector-add",
        ),
        pytest.param(
            lambda ids: deal_dataset_vector_index_task.run(ids.dataset_id, "update"),
            SegmentStatus.COMPLETED,
            True,
            id="dataset-vector-update",
        ),
        pytest.param(
            lambda ids: deal_dataset_index_update_task.run(ids.dataset_id, "upgrade"),
            SegmentStatus.COMPLETED,
            False,
            id="dataset-index-upgrade",
        ),
        pytest.param(
            lambda ids: deal_dataset_index_update_task.run(ids.dataset_id, "update"),
            SegmentStatus.COMPLETED,
            True,
            id="dataset-index-update",
        ),
    ],
)
def test_vector_load_holds_no_connection_while_it_waits(
    run: RunTask,
    segment_status: SegmentStatus,
    multimodal: bool,
    connection_use: ConnectionUse,
    stored_vectors: dict[str, str],
    sqlite_session_factory: sessionmaker[Session],
) -> None:
    ids = persist_dataset(sqlite_session_factory, segment_status=segment_status, multimodal=multimodal)

    run(ids)

    expected = {"segment-node": "parent text"}
    if ids.attachment_id is not None:
        expected[ids.attachment_id] = "image.png"
    assert stored_vectors == expected
    # A re-index opens the store for its clean first, so the open steps are checked in the next test.
    steps = [step for step in connection_use.steps if step[0] != "open vector store"]
    attachment_steps = [("embed attachment", 0), ("write vectors", 0)] if multimodal else []
    assert steps == [("embed", 0), ("write vectors", 0), *attachment_steps]
    with sqlite_session_factory() as session:
        segment = session.get_one(DocumentSegment, ids.segment_id)
        document = session.get_one(Document, ids.document_id)
        assert (segment.status, segment.enabled, segment.error) == (SegmentStatus.COMPLETED, True, None)
        assert (document.indexing_status, document.enabled, document.error) == (IndexingStatus.COMPLETED, True, None)


@pytest.mark.parametrize(
    ("doc_form", "expected"),
    [
        (IndexStructureType.PARENT_CHILD_INDEX, {"child-node": "child text"}),
        (IndexStructureType.QA_INDEX, {"segment-node": "parent text"}),
    ],
)
def test_other_document_forms_hold_no_connection_while_they_wait(
    doc_form: IndexStructureType,
    expected: dict[str, str],
    connection_use: ConnectionUse,
    stored_vectors: dict[str, str],
    sqlite_session_factory: sessionmaker[Session],
) -> None:
    ids = persist_dataset(sqlite_session_factory, doc_form=doc_form)

    add_document_to_index_task.run(ids.document_id)

    assert stored_vectors == expected
    assert connection_use.steps == [("open vector store", 0), ("embed", 0), ("write vectors", 0)]


def test_failed_embedding_still_disables_the_segment(
    connection_use: ConnectionUse,
    stored_vectors: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
    sqlite_session_factory: sessionmaker[Session],
) -> None:
    use_embeddings(monkeypatch, RecordingEmbeddings(connection_use, error="model unavailable"))
    ids = persist_dataset(sqlite_session_factory)

    enable_segment_to_index_task.run(ids.segment_id)

    assert stored_vectors == {}
    assert connection_use.steps == [("open vector store", 0), ("embed", 0)]
    with sqlite_session_factory() as session:
        segment = session.scalars(select(DocumentSegment).where(DocumentSegment.id == ids.segment_id)).one()
        assert (segment.status, segment.enabled, segment.error) == (SegmentStatus.ERROR, False, "model unavailable")


def test_keyword_load_waits_for_the_writer_lock_without_a_connection(
    connection_use: ConnectionUse,
    monkeypatch: pytest.MonkeyPatch,
    sqlite_session_factory: sessionmaker[Session],
) -> None:
    """Another writer can hold the economy index lock for up to ten minutes."""

    @contextmanager
    def lock(*_args: object, **_kwargs: object) -> Generator[None]:
        connection_use.record("wait for keyword lock")
        yield

    monkeypatch.setattr(jieba_module.redis_client, "lock", lock)
    monkeypatch.setattr(SummaryIndexAdapter, "enable_summaries_for_segments", lambda **_kwargs: None)
    apply_config_overrides(monkeypatch, KEYWORD_DATA_SOURCE_TYPE="database")
    ids = persist_dataset(sqlite_session_factory, technique=IndexTechniqueType.ECONOMY)

    enable_segment_to_index_task.run(ids.segment_id)

    assert connection_use.steps == [("wait for keyword lock", 0)]
    with sqlite_session_factory() as session:
        dataset = session.get_one(Dataset, ids.dataset_id)
        assert jieba_module.Jieba(dataset).text_exists("segment-node", session=session)
