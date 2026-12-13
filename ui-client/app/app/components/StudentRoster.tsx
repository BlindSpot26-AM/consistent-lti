"use client";

import React, { useState } from "react";
import { StudentSubmission } from "../types";

interface StudentRosterProps {
  submissions: StudentSubmission[];
  selectedStudentId: string | null;
  onSelectStudent: (studentId: string) => void;
}

export default function StudentRoster({
  submissions,
  selectedStudentId,
  onSelectStudent,
}: StudentRosterProps) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "submitted" | "scanned">("all");

  const filtered = submissions.filter((s) => {
    const matchesName = s.studentName
      .toLowerCase()
      .includes(search.toLowerCase());
    if (!matchesName) return false;
    if (filter === "submitted") return Boolean(s.text);
    if (filter === "scanned") return Boolean(s.detection);
    return true;
  });

  return (
    <aside
      className="glass-card pane-scroll"
      style={{ display: "flex", flexDirection: "column", gap: "0.875rem" }}
    >
      <h3 style={{ fontSize: "1rem" }}>Students ({submissions.length})</h3>

      <input
        type="text"
        placeholder="Search student..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        style={{
          width: "100%",
          padding: "0.55rem 0.75rem",
          borderRadius: "8px",
          border: "1px solid var(--card-border)",
          background: "rgba(15, 23, 42, 0.8)",
          color: "#f8fafc",
          fontSize: "0.875rem",
        }}
      />

      <div style={{ display: "flex", gap: "0.4rem" }}>
        {(["all", "submitted", "scanned"] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setFilter(tab)}
            style={{
              flex: 1,
              padding: "0.35rem 0.5rem",
              borderRadius: "6px",
              border: "1px solid var(--card-border)",
              background:
                filter === tab ? "var(--primary)" : "rgba(15, 23, 42, 0.6)",
              color: "#f8fafc",
              fontSize: "0.75rem",
              fontWeight: 500,
              cursor: "pointer",
              textTransform: "capitalize",
            }}
          >
            {tab}
          </button>
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
        {filtered.length === 0 ? (
          <p style={{ color: "#94a3b8", fontSize: "0.875rem" }}>
            No matching students.
          </p>
        ) : (
          filtered.map((student) => {
            const isSelected = student.studentId === selectedStudentId;
            const score = student.detection?.overallScore;

            return (
              <div
                key={student.studentId}
                onClick={() => onSelectStudent(student.studentId)}
                className={`student-row ${isSelected ? "active" : ""}`}
              >
                <div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 500 }}>
                    {student.studentName}
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "#94a3b8" }}>
                    {student.text ? "Submitted" : "No submission"}
                  </div>
                </div>

                {score !== undefined ? (
                  <span
                    style={{
                      fontSize: "0.75rem",
                      fontWeight: 600,
                      padding: "0.2rem 0.5rem",
                      borderRadius: "999px",
                      background:
                        score >= 70
                          ? "rgba(244, 63, 94, 0.2)"
                          : score >= 40
                            ? "rgba(245, 158, 11, 0.2)"
                            : "rgba(16, 185, 129, 0.2)",
                      color:
                        score >= 70
                          ? "#fda4af"
                          : score >= 40
                            ? "#fcd34d"
                            : "#6ee7b7",
                    }}
                  >
                    {Math.round(score)}%
                  </span>
                ) : (
                  <span
                    style={{
                      width: "8px",
                      height: "8px",
                      borderRadius: "50%",
                      background: student.text ? "#6366f1" : "#475569",
                    }}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
