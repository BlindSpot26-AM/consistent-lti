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
  if (existing && canvasCourseId && existing.canvas_course_id !== canvasCourseId) {
    await request(`courses?id=eq.${existing.id}`, {
      method: "PATCH", prefer: "return=minimal", body: { canvas_course_id: canvasCourseId },
    });
  }
  if (!token.platformContext.namesRoles?.context_memberships_url) {
    if (existing?.onboarded_at) return true;
    throw new Error("Canvas did not provide Names and Roles service");
  }

  let result;
  try {
    result = await lti.NamesAndRoles.getMembers(token, {
      pages: false,
      role: learnerRole,
    });
  } catch (error) {
    if (existing?.onboarded_at) {
      console.warn("Roster refresh unavailable; using stored roster:", error.message);
      return true;
    }
    throw error;
  }
  if (!Array.isArray(result?.members)) throw new Error("Invalid Canvas roster response");
  const learners = [...new Map(result.members
    .filter((member) => member.status === "Active" &&
      member.roles?.includes(learnerRole) && typeof member.user_id === "string" && member.user_id)
    .map((member) => [member.user_id, {
      lti_user_id: member.user_id,
      display_name: typeof member.name === "string" && member.name.trim()
        ? member.name.trim() : [member.given_name, member.family_name].filter(Boolean).join(" ") || null,
    }])).values()];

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
      body: learners.slice(offset, offset + 100).map((learner) => ({
        course_id: course.id,
        lti_issuer: issuer,
        ...learner,
      })),
    });
  }
  if (existing?.onboarded_at) return true;
  const updated = await request(`courses?id=eq.${course.id}`, {
    method: "PATCH",
    prefer: "return=representation",
    body: { onboarded_at: new Date().toISOString() },
  });
  if (updated.length !== 1) throw new Error("Course onboarding could not be completed");
  return true;
}

async function listCourseStudents(issuer, ltiCourseId) {
  const course = await findCourse(issuer, ltiCourseId);
  if (!course?.onboarded_at) throw new Error("Course has not completed instructor onboarding");
  const query = new URLSearchParams({
    select: "id,lti_user_id,display_name,roster_enabled",
    course_id: `eq.${course.id}`,
    order: "display_name.asc.nullslast,lti_user_id.asc",
  });
  return request(`students?${query}`);
}

async function addCourseStudent(issuer, ltiCourseId, ltiUserId, displayName) {
  const course = await findCourse(issuer, ltiCourseId);
  if (!course?.onboarded_at) throw new Error("Course has not completed instructor onboarding");
  const query = new URLSearchParams({
    select: "id,lti_user_id,display_name,roster_enabled",
    course_id: `eq.${course.id}`, lti_user_id: `eq.${ltiUserId}`, lti_issuer: `eq.${issuer}`, limit: "1",
  });
  const [existing] = await request(`students?${query}`);
  if (existing) {
    const rows = await request(`students?id=eq.${existing.id}&course_id=eq.${course.id}`, {
      method: "PATCH", prefer: "return=representation",
      body: { roster_enabled: true, ...(displayName ? { display_name: displayName } : {}) },
    });
    return rows[0];
  }
  const rows = await request("students?on_conflict=course_id,lti_user_id,lti_issuer", {
    method: "POST", prefer: "resolution=merge-duplicates,return=representation",
    body: [{ course_id: course.id, lti_user_id: ltiUserId, lti_issuer: issuer,
      display_name: displayName || null, roster_enabled: true }],
  });
  return rows[0];
}

async function updateCourseStudent(issuer, ltiCourseId, studentId, changes) {
  const course = await findCourse(issuer, ltiCourseId);
  if (!course?.onboarded_at) throw new Error("Course has not completed instructor onboarding");
  const query = new URLSearchParams({ id: `eq.${studentId}`, course_id: `eq.${course.id}`, select: "id" });
  const rows = await request(`students?${query}`, {
    method: "PATCH", prefer: "return=representation", body: changes,
  });
  return rows[0] || null;
}

function decodeVector(value) {
  const vector = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(vector) || vector.length !== 768 || !vector.every(Number.isFinite)) {
    throw new Error("Invalid stored embedding");
  }
  return vector;
}

async function refreshStudentProfile(studentId) {
  const query = new URLSearchParams({
    select: "embedding,assignment_id,lti_submission_id,lti_asset_id", student_id: `eq.${studentId}`, embedding: "not.is.null", limit: "1000",
  });
  const samples = await request(`submissions?${query}`);
  if (!samples.length) return null;
  const historyEmbeddings = samples.map((sample) => ({
    assignment_id: sample.assignment_id,
    lti_submission_id: sample.lti_submission_id,
    lti_asset_id: sample.lti_asset_id,
    embedding: decodeVector(sample.embedding),
  }));
  const centroid = Array(768).fill(0);
  for (const sample of samples) {
    const vector = decodeVector(sample.embedding);
    for (let i = 0; i < 768; i++) centroid[i] += vector[i];
  }
  const norm = Math.hypot(...centroid);
  if (!Number.isFinite(norm) || norm === 0) throw new Error("Invalid profile centroid");
  for (let i = 0; i < 768; i++) centroid[i] /= norm;
  const meanSimilarity = samples.reduce((sum, sample) => {
    const vector = decodeVector(sample.embedding);
    return sum + vector.reduce((dot, value, i) => dot + value * centroid[i], 0);
  }, 0) / samples.length;
  await request("student_profiles?on_conflict=student_id", {
    method: "POST", prefer: "resolution=merge-duplicates,return=minimal",
    body: [{ student_id: studentId, centroid, history_embeddings: historyEmbeddings, sample_count: samples.length,
      mean_similarity: meanSimilarity, updated_at: new Date().toISOString() }],
  });
  return { centroid, sampleCount: samples.length, historyEmbeddings };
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
    select: "id,display_name,roster_enabled",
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
  if (!student.roster_enabled) throw new Error("Student is not in the active course roster");
  const response = await fetch(process.env.INFERENCE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.INFERENCE_TOKEN}` },
    body: JSON.stringify({ text }), signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`Inference returned ${response.status}`);
  const { embedding, calibration } = await response.json();
  if (!Array.isArray(embedding) || embedding.length !== 768 || !embedding.every(Number.isFinite)) {
    throw new Error("Invalid model embedding");
  }
  const profileQuery = new URLSearchParams({select: "centroid,sample_count,history_embeddings", student_id: `eq.${student.id}`, limit: "1"});
  let [profile] = await request(`student_profiles?${profileQuery}`);
  if (!profile) {
    const rebuilt = await refreshStudentProfile(student.id);
    if (rebuilt) profile = { centroid: rebuilt.centroid, history_embeddings: rebuilt.historyEmbeddings };
  }
  const profileSimilarity = profile?.centroid
    ? decodeVector(profile.centroid).reduce((dot, value, i) => dot + value * embedding[i], 0)
    : null;
  // Use the profile's prior essay vectors locally. Exclude the current assignment on retries.
  const history = (profile?.history_embeddings || [])
    .filter((sample) => sample.assignment_id !== assignmentId);
  const similarities = history.map(({ embedding: value }) => {
    const vector = decodeVector(value);
    return vector.reduce((sum, x, i) => sum + x * embedding[i], 0);
  }).sort((a,b) => b-a).slice(0,20);
  const score = similarities.length ? similarities.reduce((a,b)=>a+b,0)/similarities.length : null;
  const probability = score === null ? null : 1/(1+Math.exp(-(calibration.intercept+calibration.slope*score)));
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
      embedding,
      word_count: text.trim().split(/\s+/).length,
      is_baseline: similarities.length === 0,
    }],
  });
  await refreshStudentProfile(student.id);
  return { probability, comparedSubmissions: similarities.length, profileSimilarity,
    studentName: student.display_name || null };
}

module.exports = { configured, courseIdFromToken, onboardInstructorCourse, recordSubmission,
  refreshStudentProfile, listCourseStudents, addCourseStudent, updateCourseStudent };
