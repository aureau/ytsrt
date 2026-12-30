import unittest
from unittest.mock import patch

from fastapi import BackgroundTasks

from media_extractor import server


class ExtractJobTests(unittest.TestCase):
    def setUp(self):
        self.job = server.ExtractForJobRequest(
            url="https://www.youtube.com/watch?v=abcdefghijk",
            jobId="test-job",
            workerBaseUrl="https://worker.example",
        )

    def test_default_path_still_accepts_work_in_the_background(self):
        tasks = BackgroundTasks()
        response = server.extract_for_job(self.job, tasks)
        self.assertEqual(response.status_code, 202)
        self.assertEqual(len(tasks.tasks), 1)

    def test_wait_path_reports_upload_result_and_releases_the_job(self):
        tasks = BackgroundTasks()
        with patch.object(server, "_run_extract_for_job", side_effect=[False, True]) as run:
            self.assertEqual(server.extract_for_job(self.job, tasks, wait=True).status_code, 502)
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


if __name__ == "__main__":
    unittest.main()
