const learnerRole = "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner";
const instructorRole = "http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor";

function configured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function request(resource, { method = "GET", body, prefer } = {}) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Supabase is not configured");
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(new URL(`/rest/v1/${resource}`, base), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Supabase ${resource.split("?")[0]} returned ${response.status}`);
  const content = await response.text();
  return content ? JSON.parse(content) : null;
}

function courseIdFromToken(token) {
  const id = token.platformContext?.context?.id;
  if (typeof id !== "string" || !id) throw new Error("LTI course context is missing");
  return id;
}

async function findCourse(issuer, ltiCourseId) {
  const query = new URLSearchParams({
    select: "id,lti_course_id,onboarded_at,canvas_course_id",
    lti_course_id: `eq.${ltiCourseId}`,
    lti_issuer: `eq.${issuer}`,
    limit: "1",
  });
  const rows = await request(`courses?${query}`);
  return rows[0] || null;
}

async function findCourseByCanvas(issuer, canvasCourseId) {
  const query = new URLSearchParams({
    select: "id,lti_course_id,onboarded_at",
    canvas_course_id: `eq.${canvasCourseId}`,
    lti_issuer: `eq.${issuer}`,
    limit: "1",
  });
  const rows = await request(`courses?${query}`);
  return rows[0] || null;
}

async function onboardInstructorCourse(lti, token) {
  if (!token.platformContext?.roles?.includes(instructorRole)) return false;
  if (!configured()) return false;
  const issuer = token.iss;
  const ltiCourseId = courseIdFromToken(token);
  const canvasCourseId = token.platformContext.custom?.canvas_course_id;
  const existing = await findCourse(issuer, ltiCourseId);
  if (existing?.onboarded_at) {
    if (canvasCourseId && existing.canvas_course_id !== canvasCourseId) {
      await request(`courses?id=eq.${existing.id}`, {
        method: "PATCH",
        prefer: "return=minimal",
        body: { canvas_course_id: canvasCourseId },
      });
    }
    return true;
  }
  if (!token.platformContext.namesRoles?.context_memberships_url) {
    throw new Error("Canvas did not provide Names and Roles service");
  }

  const result = await lti.NamesAndRoles.getMembers(token, {
    pages: false,
    role: learnerRole,
  });
  if (!Array.isArray(result?.members)) throw new Error("Invalid Canvas roster response");
  const learners = [...new Set(result.members
    .filter((member) => member.status === "Active" &&
      member.roles?.includes(learnerRole) && typeof member.user_id === "string" && member.user_id)
    .map((member) => member.user_id))];

  const courseRows = await request("courses?on_conflict=lti_course_id,lti_issuer", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=representation",
    body: [{
      lti_course_id: ltiCourseId,
      lti_issuer: issuer,
      ...(canvasCourseId ? { canvas_course_id: canvasCourseId } : {}),
    }],
  });
  const course = courseRows[0];
  if (!course?.id) throw new Error("Course upsert returned no ID");
  for (let offset = 0; offset < learners.length; offset += 100) {
    await request("students?on_conflict=course_id,lti_user_id,lti_issuer", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=minimal",
      body: learners.slice(offset, offset + 100).map((userId) => ({
        course_id: course.id,
        lti_user_id: userId,
        lti_issuer: issuer,
      })),
    });
  }
  const updated = await request(`courses?id=eq.${course.id}`, {
    method: "PATCH",
    prefer: "return=representation",
    body: { onboarded_at: new Date().toISOString() },
  });
  if (updated.length !== 1) throw new Error("Course onboarding could not be completed");
  return true;
}

async function recordSubmission({ issuer, ltiCourseId, canvasCourseId, ltiUserId, ltiSubmissionId, ltiAssetId, assignmentId, text }) {
  if (!configured()) return false;
  if (![issuer, ltiUserId, ltiSubmissionId, ltiAssetId, assignmentId]
    .every((value) => typeof value === "string" && value) ||
    !(ltiCourseId || canvasCourseId)) {
    throw new Error("Submission notice is missing course, student, or assignment identity");
  }
  const course = ltiCourseId
    ? await findCourse(issuer, ltiCourseId)
    : await findCourseByCanvas(issuer, canvasCourseId);
  if (!course?.onboarded_at) throw new Error("Course has not completed instructor onboarding");
  const query = new URLSearchParams({
    select: "id",
    course_id: `eq.${course.id}`,
    lti_user_id: `eq.${ltiUserId}`,
    lti_issuer: `eq.${issuer}`,
    limit: "1",
  });
  let [student] = await request(`students?${query}`);
  if (!student?.id) {
    const rows = await request("students?on_conflict=course_id,lti_user_id,lti_issuer", {
      method: "POST",
      prefer: "resolution=merge-duplicates,return=representation",
      body: [{ course_id: course.id, lti_user_id: ltiUserId, lti_issuer: issuer }],
    });
    student = rows[0];
    if (!student?.id) throw new Error("Submission student could not be registered");
  }
  await request("submissions?on_conflict=student_id,lti_submission_id,lti_asset_id", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: [{
      student_id: student.id,
      course_ref: course.id,
      course_id: course.lti_course_id,
      assignment_id: assignmentId,
      lti_submission_id: ltiSubmissionId,
      lti_asset_id: ltiAssetId,
      word_count: text.trim().split(/\s+/).length,
      is_baseline: false,
    }],
  });
  return true;
}

module.exports = { configured, courseIdFromToken, onboardInstructorCourse, recordSubmission };
