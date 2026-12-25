import { afterEach, expect, it, vi } from "vitest";
import { jobsApi } from "@/lib/api";
import { json, standInForFetch } from "./studyServer";

afterEach(() => vi.unstubAllGlobals());

const build: jobsApi.Job = {
  id: "job_1", type: "index_build", label: "Build index small", status: "running", progress: 40, message: "Training", result: null, error: null,
  created_at: 1766500000, started_at: 1766500001, finished_at: null, cancel_requested: false,
};

it("lists the server's jobs, of every type or of one", async () => {
  const sent = standInForFetch(() => ({ jobs: [build], request_id: "r" }));
  expect((await jobsApi.listJobs()).jobs).toEqual([build]);
  await jobsApi.listJobs({ type: "index_build", limit: 1 });
  expect(sent.map((s) => [s.method, s.path, Object.fromEntries(s.query)])).toEqual([
    ["GET", "/api/v1/jobs", {}],
    ["GET", "/api/v1/jobs", { type: "index_build", limit: "1" }],
  ]);
});

it("reads one job, and says when the server does not have it any more", async () => {
  const sent = standInForFetch(({ path }) => (path === "/api/v1/jobs/job_1" ? { job: build, request_id: "r" } : json({ code: "not_found", message: "No such job: a/b" }, 404)));
  expect((await jobsApi.getJob("job_1")).job).toEqual(build);
  await expect(jobsApi.getJob("a/b")).rejects.toMatchObject({ status: 404, message: "No such job: a/b" });
  expect(sent.map((s) => s.path)).toEqual(["/api/v1/jobs/job_1", "/api/v1/jobs/a%2Fb"]);
});
