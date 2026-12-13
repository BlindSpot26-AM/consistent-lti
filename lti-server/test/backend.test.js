const test = require("node:test");
const assert = require("node:assert/strict");
const { onboardInstructorCourse, recordSubmission } = require("../src/backend");

test("instructor onboarding loads all roster pages and retries safely", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test";
  let courseOnboarded = false;
  let rosterCalls = 0;
  const calls = [];
  global.fetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    calls.push({ pathname, options });
    if (pathname.endsWith("/courses") && options.method === "GET") {
      return Response.json(courseOnboarded ? [{ id: "course-uuid", lti_course_id: "course-1", onboarded_at: "2026-01-01" }] : []);
    }
    if (pathname.endsWith("/courses") && options.method === "POST") {
      return Response.json([{ id: "course-uuid" }]);
    }
    if (pathname.endsWith("/students") && options.method === "POST") {
      assert.equal(JSON.parse(options.body).length, 2);
      assert.equal(options.headers.Prefer, "resolution=merge-duplicates,return=minimal");
      return new Response(null, { status: 201 });
    }
    if (pathname.endsWith("/courses") && options.method === "PATCH") {
      courseOnboarded = true;
      return Response.json([{ id: "course-uuid" }]);
    }
    throw new Error(`Unexpected request: ${pathname}`);
  };
  const token = {
    iss: "https://canvas.example",
    platformContext: {
      context: { id: "course-1" },
      roles: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor"],
      namesRoles: { context_memberships_url: "https://canvas.example/members" },
    },
  };
  const lti = { NamesAndRoles: { getMembers: async (_token, options) => {
    rosterCalls++;
    assert.equal(options.pages, false);
    return { members: [
      { user_id: "student-1", status: "Active", roles: [options.role] },
      { user_id: "student-1", status: "Active", roles: [options.role] },
      { user_id: "student-2", status: "Active", roles: [options.role] },
      { user_id: "inactive", status: "Inactive", roles: [options.role] },
    ] };
  } } };
  assert.equal(await onboardInstructorCourse(lti, token), true);
  assert.equal(await onboardInstructorCourse(lti, token), true);
  assert.equal(rosterCalls, 1);
  assert.equal(calls.filter((call) => call.pathname.endsWith("/students")).length, 1);
});

test("submission links to onboarded course and roster student without storing text", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test";
  let written;
  global.fetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    if (pathname.endsWith("/courses")) return Response.json([{ id: "course-uuid", lti_course_id: "course-1", onboarded_at: "2026-01-01" }]);
    if (pathname.endsWith("/students")) return Response.json([{ id: "student-uuid" }]);
    if (pathname.endsWith("/submissions")) {
      written = JSON.parse(options.body)[0];
      return new Response(null, { status: 201 });
    }
    throw new Error(`Unexpected request: ${pathname}`);
  };
  assert.equal(await recordSubmission({
    issuer: "https://canvas.example", ltiCourseId: "course-1", ltiUserId: "student-1",
    ltiSubmissionId: "submission-1", ltiAssetId: "asset-1", assignmentId: "assignment-1",
    text: "A short essay sample.",
  }), true);
  assert.equal(written.student_id, "student-uuid");
  assert.equal(written.course_ref, "course-uuid");
  assert.equal(written.course_id, "course-1");
  assert.equal(written.word_count, 4);
  assert.equal(written.embedding, undefined);
  assert.equal(written.text, undefined);
});

test("existing Canvas attachments can identify a course by numeric Canvas ID", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test";
  let courseQuery;
  global.fetch = async (url, options) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/courses")) {
      courseQuery = parsed.searchParams.get("canvas_course_id");
      return Response.json([{ id: "course-uuid", lti_course_id: "course-1", onboarded_at: "2026-01-01" }]);
    }
    if (parsed.pathname.endsWith("/students")) return Response.json([{ id: "student-uuid" }]);
    if (parsed.pathname.endsWith("/submissions")) return new Response(null, { status: 201 });
    throw new Error("Unexpected request");
  };
  assert.equal(await recordSubmission({
    issuer: "https://canvas.example", canvasCourseId: "1", ltiUserId: "student-1",
    ltiSubmissionId: "submission-1", ltiAssetId: "asset-1", assignmentId: "assignment-1",
    text: "A short essay sample.",
  }), true);
  assert.equal(courseQuery, "eq.1");
});

test("a signed notice registers a learner added after initial onboarding", async () => {
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test";
  let studentWrite = false;
  global.fetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    if (pathname.endsWith("/courses")) {
      return Response.json([{ id: "course-uuid", lti_course_id: "course-1", onboarded_at: "2026-01-01" }]);
    }
    if (pathname.endsWith("/students") && options.method === "GET") return Response.json([]);
    if (pathname.endsWith("/students") && options.method === "POST") {
      studentWrite = true;
      return Response.json([{ id: "new-student-uuid" }]);
    }
    if (pathname.endsWith("/submissions")) {
      assert.equal(JSON.parse(options.body)[0].student_id, "new-student-uuid");
      return new Response(null, { status: 201 });
    }
    throw new Error("Unexpected request");
  };
  await recordSubmission({
    issuer: "https://canvas.example", ltiCourseId: "course-1", ltiUserId: "new-student",
    ltiSubmissionId: "submission-1", ltiAssetId: "asset-1", assignmentId: "assignment-1",
    text: "A short essay sample.",
  });
  assert.equal(studentWrite, true);
});
