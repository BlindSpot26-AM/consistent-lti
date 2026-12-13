"use client";

import React from "react";
import { StudentSubmission } from "../types";

interface SubmissionViewerProps {
  submission: StudentSubmission | null;
  activeSegmentId: string | null;
  onSelectSegment: (segmentId: string) => void;
}

export default function SubmissionViewer({
  submission,
  activeSegmentId,
  onSelectSegment,
}: SubmissionViewerProps) {
  if (!submission) {
    return (
      <main
        className="glass-card pane-scroll"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#94a3b8",
        }}
      >
        Select a student from the left roster to review their submission.
      </main>
    );
  }

  if (!submission.text) {
    return (
      <main
        className="glass-card pane-scroll"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          color: "#94a3b8",
          gap: "0.5rem",
        }}
      >
        <h3 style={{ color: "#f8fafc" }}>{submission.studentName}</h3>
        <p>This student has not submitted text for this assignment yet.</p>
      </main>
    );
  }

  const renderHighlightedText = () => {
    const text = submission.text!;
    const segments = submission.detection?.segments || [];

    if (segments.length === 0) {
      return text;
    }

    const sorted = [...segments].sort((a, b) => a.startIndex - b.startIndex);
    const nodes: React.ReactNode[] = [];
    let cursor = 0;

    sorted.forEach((seg) => {
      if (seg.startIndex > cursor) {
        nodes.push(text.slice(cursor, seg.startIndex));
      }

      const isHigh = seg.score >= 0.7;
      const isActive = seg.id === activeSegmentId;

      nodes.push(
        <mark
          key={seg.id}
          onClick={() => onSelectSegment(seg.id)}
          className={isHigh ? "highlight-high" : "highlight-med"}
          style={{
            color: "inherit",
            outline: isActive ? "2px solid #f8fafc" : "none",
          }}
        >
          {text.slice(seg.startIndex, seg.endIndex)}
        </mark>,
      );

      cursor = seg.endIndex;
    });

    if (cursor < text.length) {
      nodes.push(text.slice(cursor));
    }

    return nodes;
  };

  const wordCount = submission.text.trim().split(/\s+/).length;

  return (
    <main className="glass-card pane-scroll">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          borderBottom: "1px solid var(--card-border)",
          paddingBottom: "0.875rem",
          marginBottom: "1.25rem",
        }}
      >
        <div>
          <h3 style={{ fontSize: "1.125rem" }}>{submission.studentName}</h3>
          {submission.submittedAt && (
            <span style={{ fontSize: "0.8rem", color: "#94a3b8" }}>
              Submitted {new Date(submission.submittedAt).toLocaleString()}
            </span>
          )}
        </div>
        <span style={{ fontSize: "0.8rem", color: "#94a3b8" }}>
          {wordCount} words
        </span>
      </div>

      <div className="essay-body">{renderHighlightedText()}</div>
    </main>
  );
}
