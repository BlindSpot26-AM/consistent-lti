const { execFile } = require("node:child_process");
const path = require("node:path");

const dimension = 768;
const matchCount = 20;
const maxTextLength = 16_000;
const rolePrefix = "http://purl.imsglobal.org/vocab/lis/v2/membership#";
const learnerRole = `${rolePrefix}Learner`;
const instructorRole = `${rolePrefix}Instructor`;

function embed(text) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "python3",
      [path.join(__dirname, "inference.py")],
      { timeout: 5000, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          const vector = JSON.parse(stdout);
          if (
            !Array.isArray(vector) ||
            vector.length !== dimension ||
            !vector.every(Number.isFinite) ||
            !vector.some((value) => value !== 0)
          ) {
            throw new Error("Invalid embedding");
          }
          resolve(vector);
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end(text, "utf8");
  });
}

async function supabaseRequest(resource, options) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Supabase is not configured");

  const headers = { apikey: key, "Content-Type": "application/json" };
  // Legacy service-role keys are JWTs. New Supabase secret keys are not.
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;

  const url = new URL(`/rest/v1/${resource}`, base);
  const response = await fetch(url, {
    ...options,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Supabase returned ${response.status}`);
  return response.json();
}

function hasWritingHistoryConfiguration() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function compareWriting({ issuer, studentId, courseId, text }) {
  const courseQuery = new URLSearchParams({
    select: "id",
    lti_course_id: `eq.${courseId}`,
    lti_issuer: `eq.${issuer}`,
    limit: "1",
  });
  const [course] = await supabaseRequest(`courses?${courseQuery}`);
  if (!course) {
    return { consistencyScore: null, comparedSubmissions: 0, embeddingMode: "test" };
  }
  const query = new URLSearchParams({
    select: "id",
    course_id: `eq.${course.id}`,
    lti_user_id: `eq.${studentId}`,
    lti_issuer: `eq.${issuer}`,
    limit: "1",
  });
  const [student] = await supabaseRequest(`students?${query}`);
  const matches = student
    ? await supabaseRequest("rpc/match_student_submissions", {
        method: "POST",
        body: JSON.stringify({
          query_embedding: await embed(text),
          target_student_id: student.id,
          match_count: matchCount,
        }),
      })
    : [];
  const similarities = matches.map(({ similarity }) => similarity).filter((value) => value !== null);
  if (!similarities.every(Number.isFinite)) {
    throw new Error("Invalid similarity from Supabase");
  }
  const average = similarities.length
    ? similarities.reduce((sum, similarity) => sum + similarity, 0) / similarities.length
    : null;
  return {
    consistencyScore:
      average === null ? null : Math.round(Math.min(1, Math.max(0, average)) * 100),
    comparedSubmissions: similarities.length,
    embeddingMode: "test",
  };
}

async function canScoreStudent(lti, token, studentId) {
  const roles = token.platformContext?.roles || [];
  if (token.user === studentId && roles.includes(learnerRole)) return true;

  if (
    !roles.includes(instructorRole) ||
    !token.platformContext?.namesRoles?.context_memberships_url
  ) {
    return false;
  }

  const { members } = await lti.NamesAndRoles.getMembers(token, {
    pages: false,
    role: learnerRole,
  });
  return members.some(
    (member) =>
      member.user_id === studentId &&
      member.status === "Active" &&
      member.roles?.includes(learnerRole),
  );
}

function consistencyHandler(lti) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    const token = res.locals.token;
    if (!token?.iss || !token.user) {
      return res.status(401).json({ error: "A valid LTI session is required" });
    }

    const { studentId, text } = req.body || {};
    if (
      typeof studentId !== "string" ||
      !studentId.trim() ||
      studentId.length > 255 ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > maxTextLength
    ) {
      return res.status(400).json({
        error: "Provide a student LTI subject in studentId and 1–16,000 characters of text",
      });
    }

    try {
      if (!(await canScoreStudent(lti, token, studentId))) {
        return res.status(403).json({ error: "Student is outside this LTI session" });
      }
    } catch {
      return res.status(503).json({ error: "Could not verify course membership" });
    }

    if (!hasWritingHistoryConfiguration()) {
      return res.status(503).json({ error: "Supabase is not configured" });
    }

    try {
      return res.json(await compareWriting({
        issuer: token.iss,
        studentId,
        courseId: token.platformContext?.context?.id,
        text,
      }));
    } catch {
      return res.status(502).json({ error: "Could not compare writing history" });
    }
  };
}

module.exports = {
  compareWriting,
  consistencyHandler,
  embed,
  hasWritingHistoryConfiguration,
  maxTextLength,
};
