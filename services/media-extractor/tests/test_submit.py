from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from media_extractor.extract import ChunkPlan, plan_chunks
from media_extractor.submit import MAX_UPLOAD_BYTES, build_chunks_multipart, partition_chunks


def _chunk(tmp: Path, index: int, size: int) -> ChunkPlan:
    path = tmp / f"chunk_{index:03d}.ogg"
    path.write_bytes(b"x" * size)
    return ChunkPlan(
        index=index,
        offsetSeconds=float(index * 60),
        durationSeconds=60.0,
        path=str(path),
        contentType="audio/ogg",
    )


class PartitionChunksTests(unittest.TestCase):
    def test_default_keeps_typical_opus_one_per_batch(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            # ~300 KiB each — under 1 MiB default → still one-per-request once many fit? 
            # 300KiB * 3 = 900KiB < 1MiB, so one batch of 3 is ok; use sizes that force split.
            chunks = [_chunk(tmp, i, 400 * 1024) for i in range(3)]
            batches = partition_chunks(chunks)
            self.assertEqual([len(b) for b in batches], [2, 1])

    def test_single_tiny_batch_when_under_limit(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            chunks = [_chunk(tmp, i, 1024) for i in range(3)]
            batches = partition_chunks(chunks)
            self.assertEqual(len(batches), 1)
            self.assertEqual([c.index for c in batches[0]], [0, 1, 2])

    def test_splits_before_exceeding_custom_limit(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            chunks = [_chunk(tmp, i, 30 * 1024 * 1024) for i in range(5)]
            batches = partition_chunks(chunks, max_bytes=90 * 1024 * 1024)
            self.assertEqual([len(b) for b in batches], [2, 2, 1])
            for batch in batches:
                total = sum(Path(c.path).stat().st_size + 256 for c in batch)
                self.assertLessEqual(total, 90 * 1024 * 1024)

    def test_oversized_chunk_gets_its_own_batch(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            chunks = [_chunk(tmp, 0, MAX_UPLOAD_BYTES + 1)]
            batches = partition_chunks(chunks)
            self.assertEqual(len(batches), 1)
            self.assertEqual(batches[0][0].index, 0)


class MultipartTests(unittest.TestCase):
    def test_includes_expected_count_manifest_and_ogg_type(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            chunks = [_chunk(tmp, 2, 64), _chunk(tmp, 3, 64)]
            body = build_chunks_multipart(
                chunks,
                expected_chunk_count=10,
                boundary="----testBoundary",
            )
            text = body.decode("latin-1")
            self.assertIn("expectedChunkCount", text)
            self.assertIn("\r\n10\r\n", text)
            self.assertIn("Content-Type: audio/ogg", text)
            self.assertIn('filename="chunk_002.ogg"', text)
            self.assertIn('filename="chunk_003.ogg"', text)

            marker = 'name="manifest"\r\n\r\n'
            start = text.index(marker) + len(marker)
            end = text.index("\r\n", start)
            manifest = json.loads(text[start:end])
            self.assertEqual(
                manifest,
                [
                    {"index": 2, "offsetSeconds": 120.0, "durationSeconds": 60.0},
                    {"index": 3, "offsetSeconds": 180.0, "durationSeconds": 60.0},
                ],
            )


class PlanChunksTests(unittest.TestCase):
    def test_covers_duration(self) -> None:
        self.assertEqual(
            plan_chunks(150, 60),
            [(0, 0.0, 60.0), (1, 60.0, 60.0), (2, 120.0, 30.0)],
        )


if __name__ == "__main__":
    unittest.main()
