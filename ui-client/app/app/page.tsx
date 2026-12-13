"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  DetectionResult,
  LtiUser,
  StudentSubmission,
} from "./types";
import { ltiFetch } from "./lib/ltiFetch";
import SubmissionViewer from "./components/SubmissionViewer";
import DetectionPanel from "./components/DetectionPanel";

type RosterStudent = {
  id: string;
  lti_user_id: string;
  display_name: string | null;
  roster_enabled: boolean;
};

function LtiAppContent() {
  const searchParams = useSearchParams();
  const ltik = searchParams.get("ltik");

  const [user, setUser] = useState<LtiUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [roster, setRoster] = useState<RosterStudent[]>([]);
  const [newName, setNewName] = useState("");
  const [newId, setNewId] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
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
        setRoster(await ltiFetch<RosterStudent[]>("/api/roster", ltik));
        return;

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

  const addStudent = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newId.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      await ltiFetch<RosterStudent>("/api/roster", ltik, {
        method: "POST",
        body: JSON.stringify({ ltiUserId: newId.trim(), displayName: newName.trim() }),
      });
      setRoster(await ltiFetch<RosterStudent[]>("/api/roster", ltik));
      setNewId("");
      setNewName("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not add student");
    } finally {
      setSaving(false);
    }
  };

  const setStudentEnabled = async (student: RosterStudent, enabled: boolean) => {
    setSaving(true);
    setError("");
    try {
      await ltiFetch<RosterStudent>(`/api/roster/${student.id}`, ltik, {
        method: "PATCH", body: JSON.stringify({ enabled }),
      });
      setRoster(await ltiFetch<RosterStudent[]>("/api/roster", ltik));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not update roster");
    } finally {
      setSaving(false);
    }
  };

  const saveStudentName = async (student: RosterStudent) => {
    if (!editName.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      await ltiFetch<RosterStudent>(`/api/roster/${student.id}`, ltik, {
        method: "PATCH", body: JSON.stringify({ displayName: editName.trim() }),
      });
      setRoster(await ltiFetch<RosterStudent[]>("/api/roster", ltik));
      setEditingId(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not update name");
    } finally {
      setSaving(false);
    }
  };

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

  if (error && !user) {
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

  const active = roster.filter((student) => student.roster_enabled);
  const removed = roster.filter((student) => !student.roster_enabled);
  const buttonStyle: React.CSSProperties = {
    background: "#fff", border: "1px solid #888", borderRadius: 4,
    color: "#111", padding: "0.4rem 0.7rem", cursor: "pointer",
  };
  const inputStyle: React.CSSProperties = {
    border: "1px solid #999", borderRadius: 4, color: "#111", background: "#fff",
    padding: "0.5rem", width: "100%", maxWidth: 340,
  };
  return (
    <main style={{ minHeight: "100vh", background: "#fff", color: "#111", padding: "1.5rem", lineHeight: 1.5 }}>
      <div style={{ maxWidth: 760, margin: "0 auto" }}>
        <h1 style={{ fontSize: "1.5rem", marginBottom: "0.25rem" }}>Writing Fingerprint settings</h1>
        <p style={{ color: "#555", marginBottom: "1.5rem" }}>{user?.context?.title || "Course"} · Instructor roster</p>
        {error && <p role="alert" style={{ color: "#a00", marginBottom: "1rem" }}>{error}</p>}
        <section aria-labelledby="active-roster-heading">
          <h2 id="active-roster-heading" style={{ fontSize: "1.1rem", marginBottom: "0.5rem" }}>Current roster ({active.length})</h2>
          <p style={{ color: "#555", marginBottom: "0.75rem" }}>Students loaded for this course in Supabase. Removed students keep their past writing samples.</p>
          {active.length === 0 ? <p>No students are currently active.</p> : (
            <div style={{ borderTop: "1px solid #ddd" }}>
              {active.map((student) => <div key={student.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", padding: "0.7rem 0", borderBottom: "1px solid #ddd" }}>
                <div><strong>{student.display_name || "Unnamed student"}</strong><div style={{ color: "#666", fontSize: "0.85rem", overflowWrap: "anywhere" }}>LTI ID: {student.lti_user_id}</div>
                  {editingId === student.id && <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.4rem" }}><input aria-label={`Name for ${student.lti_user_id}`} value={editName} onChange={(event) => setEditName(event.target.value)} maxLength={255} style={inputStyle} /><button type="button" disabled={saving || !editName.trim()} onClick={() => saveStudentName(student)} style={buttonStyle}>Save</button></div>}
                </div>
                <div style={{ display: "flex", gap: "0.4rem" }}><button type="button" disabled={saving} onClick={() => { setEditingId(student.id); setEditName(student.display_name || ""); }} style={buttonStyle}>Edit name</button><button type="button" disabled={saving} onClick={() => setStudentEnabled(student, false)} style={buttonStyle}>Remove</button></div>
              </div>)}
            </div>
          )}
        </section>
        <section aria-labelledby="add-heading" style={{ marginTop: "2rem" }}>
          <h2 id="add-heading" style={{ fontSize: "1.1rem", marginBottom: "0.5rem" }}>Add a student</h2>
          <p style={{ color: "#555", marginBottom: "0.75rem" }}>Use the student’s LTI user ID from Canvas so submissions link to the right profile.</p>
          <form onSubmit={addStudent} style={{ display: "grid", gap: "0.7rem" }}>
            <label>Student name <span style={{ color: "#666" }}>(optional)</span><br /><input value={newName} onChange={(event) => setNewName(event.target.value)} maxLength={255} style={inputStyle} /></label>
            <label>LTI user ID<br /><input required value={newId} onChange={(event) => setNewId(event.target.value)} maxLength={255} style={inputStyle} /></label>
            <div><button type="submit" disabled={saving} style={buttonStyle}>{saving ? "Saving…" : "Add student"}</button></div>
          </form>
        </section>
        {removed.length > 0 && <section aria-labelledby="removed-heading" style={{ marginTop: "2rem" }}>
          <h2 id="removed-heading" style={{ fontSize: "1.1rem", marginBottom: "0.5rem" }}>Removed students ({removed.length})</h2>
          <div style={{ borderTop: "1px solid #ddd" }}>
            {removed.map((student) => <div key={student.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", padding: "0.7rem 0", borderBottom: "1px solid #ddd" }}>
              <div><strong>{student.display_name || "Unnamed student"}</strong><div style={{ color: "#666", fontSize: "0.85rem", overflowWrap: "anywhere" }}>LTI ID: {student.lti_user_id}</div></div>
              <button type="button" disabled={saving} onClick={() => setStudentEnabled(student, true)} style={buttonStyle}>Restore</button>
            </div>)}
          </div>
        </section>}
      </div>
    </main>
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
