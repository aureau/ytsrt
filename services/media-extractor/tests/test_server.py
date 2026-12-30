import json
import os
import unittest
from unittest.mock import patch

from fastapi import BackgroundTasks

from media_extractor import server


class ExtractJobTests(unittest.TestCase):
    def setUp(self):
        self.job = server.ExtractForJobRequest(
            url="https://www.youtube.com/watch?v=abcdefghijk",
            jobId="eb827978-4457-4d36-99df-7c6d43dcda3f",
            workerBaseUrl="https://worker.example",
        )

    def test_default_path_still_accepts_work_in_the_background(self):
        tasks = BackgroundTasks()
        response = server.extract_for_job(self.job, tasks)
        self.assertEqual(response.status_code, 202)
        self.assertEqual(len(tasks.tasks), 1)

    def test_wait_path_reports_upload_result_and_releases_the_job(self):
        tasks = BackgroundTasks()
        with patch.object(server, "_run_extract_for_job", side_effect=["Audio unavailable.", None]) as run:
            failed = server.extract_for_job(self.job, tasks, wait=True)
            self.assertEqual(failed.status_code, 502)
            self.assertEqual(json.loads(failed.body), {"completed": False, "error": "Audio unavailable."})
            self.assertEqual(server.extract_for_job(self.job, tasks, wait=True).status_code, 200)
            self.assertEqual(run.call_count, 2)
        self.assertEqual(tasks.tasks, [])
        self.assertNotIn(self.job.jobId, server.running_jobs)

    def test_wait_path_does_not_start_a_duplicate_running_job(self):
        with patch.object(server, "running_jobs", {self.job.jobId}):
            with patch.object(server, "_run_extract_for_job") as run:
                response = server.extract_for_job(self.job, BackgroundTasks(), wait=True)
        self.assertEqual(response.status_code, 409)
        run.assert_not_called()

    def test_render_requires_token_and_configured_worker(self):
        hosted = {
            "RENDER": "true",
            "EXTRACTOR_TOKEN": "test-secret",
            "WORKER_BASE_URL": self.job.workerBaseUrl,
        }
        with patch.dict(os.environ, hosted), patch.object(server, "_run_extract_for_job", return_value=None) as run:
            self.assertEqual(server.health()["ok"], True)
            with self.assertRaises(server.HTTPException) as rejected:
                server.extract_for_job(self.job, BackgroundTasks(), authorization="")
            self.assertEqual(rejected.exception.status_code, 401)
            other = self.job.model_copy(update={"workerBaseUrl": "https://other.example"})
            with self.assertRaises(server.HTTPException) as rejected:
                server.extract_for_job(other, BackgroundTasks(), authorization="Bearer test-secret")
            self.assertEqual(rejected.exception.status_code, 400)
            response = server.extract_for_job(self.job, BackgroundTasks(), authorization="Bearer test-secret")
            self.assertEqual(response.status_code, 200)
            run.assert_called_once_with(self.job)

    def test_render_disables_local_routes_and_requires_configuration(self):
        with patch.dict(os.environ, {"RENDER": "true", "EXTRACTOR_TOKEN": ""}):
            with self.assertRaises(server.HTTPException) as rejected:
                server.health()
            self.assertEqual(rejected.exception.status_code, 503)
            with self.assertRaises(server.HTTPException) as rejected:
                server.extract(server.ExtractRequest(url=self.job.url))
            self.assertEqual(rejected.exception.status_code, 404)
            with self.assertRaises(server.HTTPException) as rejected:
                server.extract_file("/tmp/media-extractor-example")
            self.assertEqual(rejected.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
