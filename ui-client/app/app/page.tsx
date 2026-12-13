"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Assignment,
  DetectionResult,
  LtiUser,
  StudentSubmission,
} from "./types";
import { ltiFetch } from "./lib/ltiFetch";
import TopBar from "./components/TopBar";
import StudentRoster from "./components/StudentRoster";
import SubmissionViewer from "./components/SubmissionViewer";
import DetectionPanel from "./components/DetectionPanel";

function LtiAppContent() {
  const searchParams = useSearchParams();
  const ltik = searchParams.get("ltik");

  const [user, setUser] = useState<LtiUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState("");
  const [submissions, setSubmissions] = useState<StudentSubmission[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);

  const isSpeedGrader = user?.messageType === "LtiSubmissionReviewRequest";

  useEffect(() => {
    async function initLti() {
      try {
        const me = await ltiFetch<LtiUser>("/api/me", ltik);
        setUser(me);

        if (
          me.messageType === "LtiSubmissionReviewRequest" &&
          me.targetAssignmentId
        ) {
          setSelectedAssignmentId(me.targetAssignmentId);
          return;
        }

        const assignmentList = await ltiFetch<Assignment[]>(
          "/api/assignments",
          ltik
        );
        setAssignments(assignmentList);
        if (assignmentList.length > 0) {
          setSelectedAssignmentId(assignmentList[0].id);
        }
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Unauthorized or session expired";
        setError(message);
      } finally {
        setLoading(false);
      }
    }

    initLti();
  }, [ltik]);

  useEffect(() => {
    if (!selectedAssignmentId) return;

    async function loadSubmissions() {
      try {
        const data = await ltiFetch<StudentSubmission[]>(
          `/api/assignments/${selectedAssignmentId}/submissions`,
          ltik
        );
        setSubmissions(data);

        if (user?.targetStudentId) {
          const matched = data.find(
            (s: StudentSubmission) => s.studentId === user.targetStudentId
          );
          setSelectedStudentId(
            matched ? matched.studentId : data[0]?.studentId || null
          );
        } else {
          setSelectedStudentId(data[0]?.studentId || null);
        }

        setActiveSegmentId(null);
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.message
            : "Failed to load student submissions";
        setError(message);
      } finally {
        setLoading(false);
      }
    }

    loadSubmissions();
  }, [selectedAssignmentId, ltik, user?.targetStudentId]);

  const handleRunDetection = async () => {
    const current = submissions.find(
      (s: StudentSubmission) => s.studentId === selectedStudentId
    );
    if (!current || !current.text) return;

    setIsScanning(true);
    try {
      const result = await ltiFetch<DetectionResult>("/api/detect", ltik, {
        method: "POST",
        body: JSON.stringify({
          assignmentId: selectedAssignmentId,
          studentId: current.studentId,
          text: current.text,
        }),
      });

      setSubmissions((prev: StudentSubmission[]) =>
        prev.map((s: StudentSubmission) =>
          s.studentId === current.studentId ? { ...s, detection: result } : s
        )
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Detection failed";
      alert(message);
    } finally {
      setIsScanning(false);
    }
  };

  if (loading) {
    return (
      <div
        style={{
          height: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div className="loading-spinner" />
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: "2rem" }}>
        <div
          className="glass-card"
          style={{ padding: "1.5rem", color: "#fda4af" }}
        >
          <h3>Session Error</h3>
          <p style={{ marginTop: "0.5rem" }}>{error}</p>
        </div>
      </div>
    );
  }

  const selectedSubmission =
    submissions.find(
      (s: StudentSubmission) => s.studentId === selectedStudentId
    ) || null;

  if (isSpeedGrader) {
    return (
      <div className="lti-shell" style={{ padding: "0.75rem" }}>
        <div className="speedgrader-grid">
          <SubmissionViewer
            submission={selectedSubmission}
            activeSegmentId={activeSegmentId}
            onSelectSegment={setActiveSegmentId}
          />

          <DetectionPanel
            submission={selectedSubmission}
            isScanning={isScanning}
            activeSegmentId={activeSegmentId}
            onRunDetection={handleRunDetection}
            onSelectSegment={setActiveSegmentId}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="lti-shell">
      <TopBar
        courseTitle={user?.context?.title || "Canvas Course"}
        assignments={assignments}
        selectedAssignmentId={selectedAssignmentId}
        onSelectAssignment={setSelectedAssignmentId}
      />

      <div className="workspace-grid">
        <StudentRoster
          submissions={submissions}
          selectedStudentId={selectedStudentId}
          onSelectStudent={(id) => {
            setSelectedStudentId(id);
            setActiveSegmentId(null);
          }}
        />

        <SubmissionViewer
          submission={selectedSubmission}
          activeSegmentId={activeSegmentId}
          onSelectSegment={setActiveSegmentId}
        />

        <DetectionPanel
          submission={selectedSubmission}
          isScanning={isScanning}
          activeSegmentId={activeSegmentId}
          onRunDetection={handleRunDetection}
          onSelectSegment={setActiveSegmentId}
        />
      </div>
    </div>
  );
}

export default function LtiPage() {
  return (
    <Suspense
      fallback={
        <div
          style={{
            height: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div className="loading-spinner" />
        </div>
      }
    >
      <LtiAppContent />
    </Suspense>
  );
}
