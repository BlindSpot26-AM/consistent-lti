const { execFile } = require("node:child_process");
const { createHash, createPublicKey, verify } = require("node:crypto");
const path = require("node:path");
const LtiAuth = require("ltijs/dist/Utils/Auth");
const { createDocumentReportStore } = require("./documentReports");
const { configured, courseIdFromToken, onboardInstructorCourse, recordSubmission } = require("./backend");
const {
  compareWriting,
  embed,
  hasWritingHistoryConfiguration,
  maxTextLength,
} = require("./consistency");

const noticePath = "/lti/document-processor/notices";
const noticeType = "LtiAssetProcessorSubmissionNotice";
const reviewType = "LtiReportReviewRequest";
const reportType = "writing_fingerprint_test";
const claim = "https://purl.imsglobal.org/spec/lti/claim/";
const scope = "https://purl.imsglobal.org/spec/lti/scope/";
const maxAssetBytes = 5 * 1024 * 1024;
const assetFormats = {
  "text/html": "html",
  "text/plain": "plain",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

function readJwt(jwt) {
  const [header, payload, signature, extra] = jwt.split(".");
  if (!header || !payload || !signature || extra !== undefined) {
    throw new Error("Invalid JWT format");
  }
  return {
    header: JSON.parse(Buffer.from(header, "base64url")),
    payload: JSON.parse(Buffer.from(payload, "base64url")),
    signature: Buffer.from(signature, "base64url"),
    signed: Buffer.from(`${header}.${payload}`),
  };
}

async function getPlatform(lti, issuer, clientId) {
  const platform = await lti.getPlatform(issuer, clientId);
  if (!platform || !(await platform.platformActive())) {
    throw new Error("Unregistered platform");
  }
  return platform;
}

async function verifyNotice(lti, jwt) {
  const { header, payload, signature, signed } = readJwt(jwt);
  const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const clientId = payload.azp || audience[0];
  const now = Math.floor(Date.now() / 1000);
  if (
    header.alg !== "RS256" || typeof header.kid !== "string" ||
    typeof payload.iss !== "string" || typeof clientId !== "string" ||
    !audience.includes(clientId) || (audience.length > 1 && !payload.azp) ||
    !Number.isInteger(payload.exp) || payload.exp <= now ||
    !Number.isInteger(payload.iat) || payload.iat > now + 60 ||
    payload[`${claim}version`] !== "1.3.0" ||
    typeof payload[`${claim}deployment_id`] !== "string" ||
    payload[`${claim}notice`]?.type !== noticeType
  ) {
    throw new Error("Invalid submission notice claims");
  }
  const platform = await getPlatform(lti, payload.iss, clientId);
  const config = await platform.platformAuthConfig();
  let publicKey;
  if (config.method === "JWK_SET") {
    const response = await fetch(config.key, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Platform signing keys unavailable");
    const { keys } = await response.json();
    const key = keys.find(({ kid, kty }) => kid === header.kid && kty === "RSA");
    publicKey = createPublicKey({ key, format: "jwk" });
  } else if (config.method === "JWK_KEY") {
    publicKey = createPublicKey({ key: config.key, format: "jwk" });
  } else if (config.method === "RSA_KEY") {
    publicKey = createPublicKey(config.key);
  } else {
    throw new Error("Unsupported signing key format");
  }
  if (!verify("RSA-SHA256", signed, publicKey, signature)) {
    throw new Error("Invalid notice signature");
  }
  return { payload, platform };
}

async function canvasServiceUrl(platform, value) {
  const url = new URL(value);
  const allowedOrigins = [
    await platform.platformAuthEndpoint(),
    await platform.platformAccessTokenEndpoint(),
    process.env.CANVAS_LTI_SERVICE_ORIGIN,
  ].filter(Boolean).map((endpoint) => new URL(endpoint).origin);
  if (url.username || url.password || !allowedOrigins.includes(url.origin)) {
    throw new Error("Unregistered Canvas service origin");
  }
  return url;
}

async function canvasToken(platform, suffix) {
  const token = await platform.platformAccessToken(scope + suffix);
  return `Bearer ${token.access_token}`;
}

async function configureDocumentProcessor(lti, token, req, res) {
  const settings = token.platformContext.deepLinkingSettings;
  if (req.token || typeof req.body?.id_token !== "string" ||
      !settings?.accept_types?.includes("ltiAssetProcessor")) {
    return res.status(400).send("Canvas did not request a Document Processor.");
  }
  try {
    await onboardInstructorCourse(lti, token);
    const ltiCourseId = courseIdFromToken(token);
    // ltijs calls this hook only after validating the launch. It omits the PNS
    // extension from its normalized token, so read it from the validated POST.
    const { payload } = readJwt(req.body.id_token);
    const pns = payload[`${claim}platformnotificationservice`];
    if (!pns?.notice_types_supported?.includes(noticeType)) {
      throw new Error("Canvas does not advertise submission notices");
    }
    const platform = await getPlatform(lti, token.iss, token.clientId);
    const serviceUrl = await canvasServiceUrl(platform, pns.platform_notification_service_url);
    if (!/^\/api\/lti\/notice-handlers\/\d+$/.test(serviceUrl.pathname)) {
      throw new Error("Invalid notice handler service path");
    }
    const handler = new URL(
      process.env.DOCUMENT_PROCESSOR_NOTICE_URL || noticePath,
      process.env.SERVER_URL,
    ).href;
    const response = await fetch(serviceUrl, {
      method: "PUT",
      headers: {
        Authorization: await canvasToken(platform, "noticehandlers"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ notice_type: noticeType, handler }),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Canvas notice registration returned ${response.status}`);
    await response.body?.cancel();

    const form = await lti.DeepLinking.createDeepLinkingForm(token, [{
      type: "ltiAssetProcessor",
      title: "Writing Fingerprint",
      text: "Writing consistency preview",
      custom: { writing_fingerprint_course_id: ltiCourseId },
    }]);
    return res.type("html").send(form);
  } catch (error) {
    console.warn("Document Processor setup failed:", error.message);
    return res.status(502).send("Canvas could not register the Document Processor notice handler.");
  }
}

class AssetProblem extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function downloadAsset(url, token, checksum) {
  const signal = AbortSignal.timeout(8000);
  let response = await fetch(url, {
    headers: { Authorization: token },
    redirect: "manual",
    signal,
  });
  for (let redirects = 0; redirects < 3 && [301, 302, 303, 307, 308].includes(response.status); redirects++) {
    const target = new URL(response.headers.get("location"), url);
    await response.body?.cancel();
    const storageOrigin = process.env.CANVAS_ASSET_STORAGE_ORIGIN;
    if (target.username || target.password ||
        (target.origin !== url.origin &&
         (target.protocol !== "https:" || target.origin !== storageOrigin))) {
      throw new Error("Unregistered asset storage origin");
    }
    // Canvas supplies a signed storage URL. Never forward its bearer token.
    response = await fetch(target, { redirect: "manual", signal });
    url = target;
  }
  if (!response.ok || !response.body) throw new Error("Canvas asset download failed");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxAssetBytes) {
      throw new AssetProblem("ASSET_TOO_LARGE", "This document exceeds the 5 MB processing limit.");
    }
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks, bytes);
  if (createHash("sha256").update(data).digest("base64") !== checksum) {
    throw new Error("Canvas asset checksum did not match");
  }
  return data;
}

function extractText(data, format) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "python3",
      [path.join(__dirname, "extract_submission.py"), format, String(maxTextLength)],
      { timeout: 10_000, maxBuffer: 96 * 1024 },
      (error, stdout) => error ? reject(error) : resolve(stdout),
    );
    child.stdin.on("error", reject);
    child.stdin.end(data);
  });
}

function authorshipSentence(probability, studentName) {
  const name = studentName || "this student";
  if (probability >= 0.9) return `This submission is estimated to be very likely written by ${name}.`;
  if (probability >= 0.7) return `This submission is estimated to be likely written by ${name}.`;
  if (probability <= 0.1) return `This submission is estimated to be very unlikely written by ${name}.`;
  if (probability <= 0.3) return `This submission is estimated to be unlikely written by ${name}.`;
  return `The estimate is inconclusive about whether ${name} wrote this submission.`;
}

async function processAsset(asset, url, getAssetToken, metadata) {
  const contentType = String(asset.content_type).split(";")[0].trim().toLowerCase();
  const format = Object.hasOwn(assetFormats, contentType) ? assetFormats[contentType] : null;
  if (!format) {
    throw new AssetProblem("UNSUPPORTED_ASSET_TYPE", "Supported documents are Canvas text, TXT, PDF, and DOCX.");
  }
  if (asset.size > maxAssetBytes) {
    throw new AssetProblem("ASSET_TOO_LARGE", "This document exceeds the 5 MB processing limit.");
  }
  let data;
  try {
    data = await downloadAsset(url, await getAssetToken(), asset.sha256_checksum);
  } catch (error) {
    if (error instanceof AssetProblem) throw error;
    throw new AssetProblem("DOWNLOAD_FAILED", "Canvas could not deliver this document.");
  }
  let text;
  try {
    text = await extractText(data, format);
  } catch {
    throw new AssetProblem("TEXT_EXTRACTION_FAILED", "Text could not be extracted from this document.");
  }
  if (!text) {
    throw new AssetProblem("ASSET_TOO_SMALL", "This document has no readable text.");
  }
  if (text.length > maxTextLength) {
    throw new AssetProblem("ASSET_TOO_LARGE", "Extracted text exceeds the 16,000-character limit.");
  }

  if (text.trim().split(/\s+/).length < 80) {
    throw new AssetProblem("ASSET_TOO_SMALL", "At least 80 words are required for writing comparison.");
  }
  const result = await recordSubmission({ ...metadata, ltiAssetId: asset.asset_id, text });
  if (!result) throw new Error("Supabase is not configured");
  return result.probability === null
    ? { result: "Baseline saved", comment: "The trained v2 model saved this writing sample. No earlier assignment is available for comparison." }
    : { result: `Estimated authorship match: ${Math.round(result.probability*100)}%`,
        comment: `${authorshipSentence(result.probability, result.studentName)} Calibrated v2 estimate using ${result.comparedSubmissions} prior samples and a 50% same-author prior. This estimate is not proof of authorship.` };

}

async function processNotice({ payload, platform }, store) {
  const studentId = payload[`${claim}for_user`]?.user_id;
  const ltiCourseId = payload[`${claim}custom`]?.writing_fingerprint_course_id ||
    payload[`${claim}context`]?.id;
  const canvasCourseId = payload[`${claim}custom`]?.canvas_course_id;
  const ltiSubmissionId = payload[`${claim}submission`]?.id;
  const assignmentId = payload[`${claim}activity`]?.id;
  const assets = payload[`${claim}assetservice`]?.assets;
  if (typeof studentId !== "string" ||
      (typeof ltiCourseId !== "string" && typeof canvasCourseId !== "string") ||
      typeof ltiSubmissionId !== "string" || typeof assignmentId !== "string" ||
      !Array.isArray(assets) || !assets.length) {
    throw new Error("Missing course, student, assignment, submission, or assets");
  }
  const reportUrl = await canvasServiceUrl(platform, payload[`${claim}assetreport`]?.report_url);
  const processorPath = reportUrl.pathname.match(/^(\/api\/lti\/asset_processors\/\d+)\/reports$/)?.[1];
  if (!processorPath) throw new Error("Invalid asset report service path");
  const urls = assets.map((asset) => {
    const url = new URL(asset.url);
    if (typeof asset.asset_id !== "string" || url.origin !== reportUrl.origin ||
        url.username || url.password ||
        url.pathname !== `${processorPath}/assets/${encodeURIComponent(asset.asset_id)}`) {
      throw new Error("Invalid Canvas asset URL");
    }
    return url;
  });
  const reportToken = await canvasToken(platform, "report");
  let assetToken;
  const getAssetToken = () => assetToken ||= canvasToken(platform, "asset.readonly");
  const timestamp = new Date(payload.iat * 1000).toISOString();
  const clientId = await platform.platformClientId();
  for (const [index, asset] of assets.entries()) {
    const report = {
      assetId: asset.asset_id,
      type: reportType,
      title: "Writing Fingerprint",
      timestamp,
      priority: 0,
      processingProgress: "Processed",
      visibleToOwner: false,
    };
    try {
      Object.assign(report, await processAsset(asset, urls[index], getAssetToken, {
        issuer: payload.iss,
        ltiCourseId,
        canvasCourseId,
        ltiUserId: studentId,
        ltiSubmissionId,
        assignmentId,
      }));
    } catch (error) {
      report.processingProgress = "Failed";
      report.errorCode = error instanceof AssetProblem ? error.code : "PROCESSING_FAILED";
      report.comment = error instanceof AssetProblem ? error.message : "Writing comparison could not be completed.";
    }
    if (report.processingProgress === "Processed") {
      await store.save(
        [payload.iss, clientId, payload[`${claim}deployment_id`], asset.asset_id],
        report,
      );
    }
    const response = await fetch(reportUrl, {
      method: "POST",
      headers: { Authorization: reportToken, "Content-Type": "application/json" },
      body: JSON.stringify(report),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 201 && response.status !== 409) {
      throw new Error(`Canvas report service returned ${response.status}`);
    }
    await response.body?.cancel();
  }
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function registerDocumentProcessor(lti, databaseOptions) {
  const store = createDocumentReportStore(databaseOptions);
  const validateCoreClaims = LtiAuth.claimValidation;
  // ltijs 5 validates the signature, issuer, audience, and OIDC nonce before
  // it dispatches to its core claim validator. Add the newer review message
  // at that validation step, reusing its shared launch claim checks.
  LtiAuth.claimValidation = async function validateDocumentReview(payload) {
    if (payload[`${claim}message_type`] !== reviewType) {
      return validateCoreClaims.call(this, payload);
    }
    if (
      payload[`${claim}assetreport_type`] !== reportType ||
      typeof payload[`${claim}asset`]?.id !== "string" ||
      typeof payload[`${claim}submission`]?.id !== "string"
    ) {
      throw new Error("INVALID_DOCUMENT_REPORT_REVIEW");
    }
    return validateCoreClaims.call(this, {
      ...payload,
      [`${claim}message_type`]: "LtiDeepLinkingRequest",
    });
  };

  lti.onDeepLinking((token, req, res) => configureDocumentProcessor(lti, token, req, res));
  lti.whitelist({ route: noticePath, method: "POST" });
  lti.app.post(noticePath, async (req, res) => {
    const notices = req.body?.notices;
    if (!Array.isArray(notices) || !notices.length ||
        notices.some((notice) => typeof notice?.jwt !== "string")) {
      return res.status(400).json({ error: "Expected signed Canvas notices" });
    }
    let verified;
    try {
      verified = await Promise.all(notices.map(({ jwt }) => verifyNotice(lti, jwt)));
    } catch {
      return res.status(401).json({ error: "Canvas notice verification failed" });
    }
    const results = await Promise.allSettled(
      verified.map((notice) => processNotice(notice, store)),
    );
    if (results.some(({ status }) => status === "rejected")) {
      for (const { status, reason } of results) {
        if (status === "rejected") console.warn("Document Processor notice failed:", reason.message);
      }
      return res.status(502).json({ error: "One or more Canvas reports could not be delivered" });
    }
    return res.sendStatus(204);
  });

  return async (token, req, res) => {
    if (token.platformContext.messageType !== reviewType) return false;
    res.set("Cache-Control", "no-store");
    if (req.token || typeof req.body?.id_token !== "string") {
      res.status(401).send("Open this report from Canvas SpeedGrader.");
      return true;
    }

    try {
      const { payload } = readJwt(req.body.id_token);
      const report = await store.find([
        token.iss, token.clientId, token.deploymentId, payload[`${claim}asset`].id,
      ]);
      if (!report) {
        res.status(404).send("Report details are unavailable. The summary is in Canvas SpeedGrader.");
        return true;
      }
      res.type("html").send(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Writing Fingerprint report</title>
<main>
  <h1>Writing Fingerprint</h1>
  <h2>${escapeHtml(report.result)}</h2>
  <p>${escapeHtml(report.comment)}</p>
</main>
</html>`);
    } catch {
      res.status(502).send("Report details could not be loaded.");
    }
    return true;
  };
}

module.exports = { registerDocumentProcessor };
