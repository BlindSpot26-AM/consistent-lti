/* eslint-disable no-console */
require("dotenv").config();
const { execFile } = require("child_process");
const path = require("path");
const lti = require("ltijs").Provider;
const Database = require("ltijs-sequelize");
const { consistencyHandler } = require("./consistency");
const { registerDocumentProcessor } = require("./documentProcessor");
const { onboardInstructorCourse, courseIdFromToken, listCourseStudents,
  addCourseStudent, updateCourseStudent } = require("./backend");

// Database configuration
const dbOptions = {
  host: process.env.DB_HOST || "localhost",
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || "ltidb",
  user: process.env.DB_USER || "ltiuser",
  pass: process.env.DB_PASS || "ltipassword",
  dialect: "postgres",
  logging: false,
};

// Initialize Ltijs Provider
lti.setup(
  process.env.LTI_KEY,
  {
    plugin: new Database(dbOptions.database, dbOptions.user, dbOptions.pass, {
      host: dbOptions.host,
      dialect: dbOptions.dialect,
      logging: dbOptions.logging,
      port: dbOptions.port,
    }),
  },
  {
    appUrl: "/lti/launch",
    loginUrl: "/lti/login",
    keysetUrl: "/lti/keys",
    dynRegRoute: "/lti/register",
    dynReg: {
      url: process.env.SERVER_URL || "http://localhost:4000",
      name: "Writing Fingerprint LTI",
      description: "Writing fingerprint analysis tool",
      logo: "https://wikimedia.org",
      redirectUris: [],
      customParameters: {},
      autoActivate: true,
    },
    cookies: {
      secure: true,
      sameSite: "None",
      partitioned: true,
    },
    cors: false,
    ltiaas: true,
    devMode: true,
  },
);

// Middleware: Extract Bearer Token for LTIaaS mode
lti.app.use((req, res, next) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split(" ")[1];
    req.token = token;
    req.query.ltik = token;
  }
  next();
});

// Helper: Fetch from Canvas REST API
async function canvasFetch(endpoint) {
  const baseUrl = process.env.CANVAS_API_URL;
  const apiToken = process.env.CANVAS_API_TOKEN;
  const res = await fetch(`${baseUrl}/api/v1${endpoint}`, {
    headers: { Authorization: `Bearer ${apiToken}` },
  });
  if (!res.ok) {
    throw new Error(`Canvas API error (${res.status}): ${await res.text()}`);
  }
  return res.json();
}

const setup = async () => {
  const reviewDocumentReport = registerDocumentProcessor(lti, dbOptions);

  // LTI Launch Callback
  lti.onConnect(async (token, req, res) => {
    if (await reviewDocumentReport(token, req, res)) return;
    try {
      await onboardInstructorCourse(lti, token);
    } catch (error) {
      console.warn("Course onboarding failed:", error.message);
      return res.status(502).send("Canvas roster onboarding could not be completed. Please relaunch the tool.");
    }

    const uiUrl = process.env.UI_URL || "";
    return res.redirect(`${uiUrl}/app?ltik=${res.locals.ltik}`);
  });

  // SpeedGrader Submission Review Launch Callback (LtiSubmissionReviewRequest)
  if (typeof lti.onSubmissionReview === "function") {
    lti.onSubmissionReview(async (token, req, res) => {
      try {
        await onboardInstructorCourse(lti, token);
      } catch (error) {
        console.warn("Course onboarding failed:", error.message);
        return res.status(502).send("Canvas roster onboarding could not be completed. Please relaunch the tool.");
      }

      const uiUrl = process.env.UI_URL || "";
      return res.redirect(`${uiUrl}/app?ltik=${res.locals.ltik}`);
    });
  }

  // Handle Dynamic Registration
  lti.onDynamicRegistration(async (req, res) => {
    try {
      if (!req.query.openid_configuration) {
        return res.status(400).send({ error: "Missing openid_configuration" });
      }
      const message = await lti.DynamicRegistration.register(
        req.query.openid_configuration,
        req.query.registration_token,
      );
      res.setHeader("Content-type", "text/html");
      res.send(message);
    } catch (err) {
      console.log("Dynamic Registration Error:", err);
      if (err.message === "PLATFORM_ALREADY_REGISTERED") {
        return res.status(403).send("Platform already registered");
      }
      return res.status(500).send({ error: err.message });
    }
  });

  // 1. Get Current LTI User, Launch Mode (SpeedGrader vs Course Nav), & Target Student
  lti.app.get("/api/me", (req, res) => {
    if (!res.locals.token) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const platformContext = res.locals.token.platformContext || {};
    const custom = platformContext.custom || {};
    const forUser = platformContext.forUser || {};

    return res.json({
      name: res.locals.token.userInfo.name,
      email: res.locals.token.userInfo.email,
      roles: platformContext.roles,
      messageType: platformContext.messageType || "LtiResourceLinkRequest",
      targetStudentId: custom.canvas_user_id || forUser.userId || null,
      targetAssignmentId: custom.canvas_assignment_id || null,
      context: res.locals.context,
    });
  });

  const instructorRole = "http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor";
  function rosterContext(res) {
    const token = res.locals.token;
    if (!token) return { status: 401, error: "Unauthorized" };
    if (!token.platformContext?.roles?.includes(instructorRole)) {
      return { status: 403, error: "Instructor access required" };
    }
    try {
      return { issuer: token.iss, courseId: courseIdFromToken(token) };
    } catch {
      return { status: 400, error: "Course context is missing" };
    }
  }

  lti.app.get("/api/roster", async (req, res) => {
    const context = rosterContext(res);
    if (context.error) return res.status(context.status).json({ error: context.error });
    try {
      return res.json(await listCourseStudents(context.issuer, context.courseId));
    } catch (error) {
      console.error("Roster list failed:", error);
      return res.status(502).json({ error: "Could not load course roster" });
    }
  });

  lti.app.post("/api/roster", async (req, res) => {
    const context = rosterContext(res);
    if (context.error) return res.status(context.status).json({ error: context.error });
    const ltiUserId = typeof req.body?.ltiUserId === "string" ? req.body.ltiUserId.trim() : "";
    const displayName = typeof req.body?.displayName === "string" ? req.body.displayName.trim() : "";
    if (!ltiUserId || ltiUserId.length > 255 || displayName.length > 255) {
      return res.status(400).json({ error: "A valid LTI user ID is required" });
    }
    try {
      return res.status(201).json(await addCourseStudent(context.issuer, context.courseId, ltiUserId, displayName));
    } catch (error) {
      console.error("Roster add failed:", error);
      return res.status(502).json({ error: "Could not add student" });
    }
  });

  lti.app.patch("/api/roster/:studentId", async (req, res) => {
    const context = rosterContext(res);
    if (context.error) return res.status(context.status).json({ error: context.error });
    const enabled = req.body?.enabled;
    const displayName = typeof req.body?.displayName === "string" ? req.body.displayName.trim() : null;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.studentId) ||
        (typeof enabled !== "boolean" && displayName === null) ||
        (displayName !== null && (!displayName || displayName.length > 255))) {
      return res.status(400).json({ error: "Invalid roster change" });
    }
    try {
      const student = await updateCourseStudent(context.issuer, context.courseId, req.params.studentId, {
        ...(typeof enabled === "boolean" ? { roster_enabled: enabled } : {}),
        ...(displayName !== null ? { display_name: displayName } : {}),
      });
      return student ? res.json(student) : res.status(404).json({ error: "Student not found in this course" });
    } catch (error) {
      console.error("Roster update failed:", error);
      return res.status(502).json({ error: "Could not update student" });
    }
  });

  // 2. Get Assignments for the launched Canvas course
  lti.app.get("/api/assignments", async (req, res) => {
    if (!res.locals.token) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    try {
      const custom = res.locals.token.platformContext.custom || {};
      const courseId = custom.canvas_course_id;

      if (!courseId || !process.env.CANVAS_API_TOKEN) {
        return res.json([{ id: "demo-1", name: "Sample Essay Assignment" }]);
      }

      const assignments = await canvasFetch(`/courses/${courseId}/assignments`);
      return res.json(
        assignments.map((a) => ({
          id: String(a.id),
          name: a.name,
        })),
      );
    } catch (err) {
      console.error("Error fetching assignments:", err);
      return res.status(500).json({ error: err.message });
    }
  });

  // 3. Get Student Submissions for a selected assignment
  lti.app.get("/api/assignments/:assignmentId/submissions", async (req, res) => {
    if (!res.locals.token) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    try {
      const { assignmentId } = req.params;
      const custom = res.locals.token.platformContext.custom || {};
      const courseId = custom.canvas_course_id;

      if (!courseId || !process.env.CANVAS_API_TOKEN) {
        return res.json([
          {
            studentId: "stu-1",
            studentName: "Alex Rivera",
            submittedAt: new Date().toISOString(),
            text: "Artificial intelligence has rapidly transformed modern educational environments. By automating routine tasks, educators can focus more deeply on individualized student mentorship.",
          },
          {
            studentId: "stu-2",
            studentName: "Jordan Lee",
            submittedAt: null,
            text: null,
          },
        ]);
      }

      const submissions = await canvasFetch(
        `/courses/${courseId}/assignments/${assignmentId}/submissions?include[]=user`,
      );

      const formatted = submissions
        .filter((sub) => sub.user && sub.user.name !== "Test Student")
        .map((sub) => ({
          studentId: String(sub.user_id),
          studentName: sub.user.name,
          submittedAt: sub.submitted_at || null,
          text: sub.body ? sub.body.replace(/<[^>]*>?/gm, "").trim() : null,
        }));

      return res.json(formatted);
    } catch (err) {
      console.error("Error fetching submissions:", err);
      return res.status(500).json({ error: err.message });
    }
  });

  // Authenticated authorship comparison requires an LTI student subject.
  lti.app.post("/api/detect", consistencyHandler(lti));

  lti.app.post("/api/consistency", consistencyHandler(lti));

  // Deep Linking Route
  lti.app.post("/lti/deeplink", async (req, res) => {
    return res.sendStatus(200);
  });

  // Deploy
  const port = process.env.PORT || 4000;
  lti.app.enable("trust proxy");

  await lti.deploy({ port, serverless: false });

  // Register Platforms (Manual Config)
  const issuerUrl = process.env.LMS_ISSUER_URL;
  const clientId = process.env.LMS_CLIENT_ID;
  const authUrl = process.env.LMS_AUTH_URL;
  const tokenUrl = process.env.LMS_TOKEN_URL;
  const keysetUrl = process.env.LMS_KEYSET_URL;

  if (issuerUrl && clientId) {
    try {
      await lti.registerPlatform({
        url: issuerUrl,
        name: "LMS Platform",
        clientId: clientId,
        authenticationEndpoint: authUrl,
        accesstokenEndpoint: tokenUrl,
        authConfig: { method: "JWK_SET", key: keysetUrl },
      });
      console.log(`Registered platform: ${issuerUrl}`);
    } catch (err) {
      console.log("Platform already registered or error:", err.message);
    }
  }

  console.log(`LTI Provider listening on port ${port}`);
};

setup();
