"use client";

import React from "react";
import { Assignment } from "../types";

interface TopBarProps {
  courseTitle: string;
  assignments: Assignment[];
  selectedAssignmentId: string;
  onSelectAssignment: (id: string) => void;
}

export default function TopBar({
  courseTitle,
  assignments,
  selectedAssignmentId,
  onSelectAssignment,
}: TopBarProps) {
  return (
    <header
      className="glass-card"
      style={{
        padding: "0.875rem 1.25rem",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "1rem",
        flexWrap: "wrap",
      }}
    >
      <div>
        <span
          style={{
            fontSize: "0.75rem",
            textTransform: "uppercase",
            letterSpacing: "0.08em",
            color: "#94a3b8",
          }}
        >
          Writing Fingerprint
        </span>
        <h2 style={{ fontSize: "1.125rem", marginTop: "0.15rem" }}>
          {courseTitle || "Canvas Course"}
        </h2>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
        <label
          htmlFor="assignment-select"
          style={{ fontSize: "0.875rem", color: "#cbd5e1" }}
        >
          Assignment:
        </label>
        <select
          id="assignment-select"
          value={selectedAssignmentId}
          onChange={(e) => onSelectAssignment(e.target.value)}
          style={{
            background: "rgba(15, 23, 42, 0.9)",
            color: "#f8fafc",
            border: "1px solid var(--card-border)",
            borderRadius: "8px",
            padding: "0.5rem 0.75rem",
            fontSize: "0.875rem",
            minWidth: "220px",
          }}
        >
          {assignments.length === 0 && (
            <option value="">No assignments found</option>
          )}
          {assignments.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
    </header>
  );
}
