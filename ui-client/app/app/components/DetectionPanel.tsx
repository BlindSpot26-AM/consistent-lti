"use client";

import React from "react";
import { StudentSubmission } from "../types";

interface DetectionPanelProps {
  submission: StudentSubmission | null;
  isScanning: boolean;
  activeSegmentId: string | null;
  onRunDetection: () => void;
  onSelectSegment: (segmentId: string) => void;
}

export default function DetectionPanel({
  submission,
  isScanning,
  activeSegmentId,
  onRunDetection,
  onSelectSegment,
}: DetectionPanelProps) {
  if (!submission || !submission.text) {
    return (
      <aside
        className="glass-card pane-scroll"
        style={{ color: "#94a3b8", fontSize: "0.875rem" }}
      >
        <h3
          style={{ color: "#f8fafc", fontSize: "1rem", marginBottom: "0.5rem" }}
        >
          sBERT Analysis
        </h3>
        <p>Select a submitted student essay to run AI detection.</p>
      </aside>
    );
  }

  const detection = submission.detection;

  return (
    <aside
      className="glass-card pane-scroll"
      style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <h3 style={{ fontSize: "1rem" }}>sBERT Analysis</h3>
        {detection && !isScanning && (
          <button
            onClick={onRunDetection}
            style={{
              background: "transparent",
              border: "1px solid var(--card-border)",
              color: "#cbd5e1",
              padding: "0.3rem 0.6rem",
              borderRadius: "6px",
              fontSize: "0.75rem",
              cursor: "pointer",
            }}
          >
            Re-run
          </button>
        )}
      </div>

      {isScanning ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: "2.5rem 1rem",
            gap: "1rem",
            textAlign: "center",
          }}
        >
          <div className="loading-spinner" />
          <p style={{ fontSize: "0.875rem", color: "#cbd5e1" }}>
            Running fine-tuned sBERT embeddings...
          </p>
        </div>
      ) : !detection ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "1rem",
            padding: "1rem 0",
          }}
        >
          <p
            style={{ fontSize: "0.875rem", color: "#cbd5e1", lineHeight: 1.5 }}
          >
            Run semantic fingerprint detection on{" "}
            <strong>{submission.studentName}</strong>&apos;s submission.
          </p>
          <button className="btn" onClick={onRunDetection}>
            Run AI Detection
          </button>
        </div>
      ) : (
        <>
          <div
            style={{
              padding: "1rem",
              borderRadius: "12px",
              background: "rgba(15, 23, 42, 0.7)",
              border: "1px solid var(--card-border)",
            }}
          >
            <div style={{ fontSize: "0.75rem", color: "#94a3b8" }}>
              AI Probability Score
            </div>
            <div
              style={{
                fontSize: "2rem",
                fontWeight: 700,
                marginTop: "0.2rem",
                color:
                  detection.overallScore >= 70
                    ? "#f43f5e"
                    : detection.overallScore >= 40
                      ? "#f59e0b"
                      : "#10b981",
              }}
            >
              {Math.round(detection.overallScore)}%
            </div>
            <div style={{ fontSize: "0.85rem", color: "#e2e8f0" }}>
              Classification: <strong>{detection.label}</strong>
            </div>
          </div>

          <p
            style={{
              fontSize: "0.75rem",
              color: "#94a3b8",
              lineHeight: 1.4,
            }}
          >
            Probabilistic output from fine-tuned sBERT. Review highlighted
            passages in context before making academic integrity decisions.
          </p>

          <div
            style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}
          >
            <h4 style={{ fontSize: "0.85rem", color: "#cbd5e1" }}>
              Flagged Passages ({detection.segments.length})
            </h4>

            {detection.segments.length === 0 ? (
              <p style={{ fontSize: "0.8rem", color: "#94a3b8" }}>
                No high-confidence AI segments detected.
              </p>
            ) : (
              detection.segments.map((seg) => (
                <div
                  key={seg.id}
                  onClick={() => onSelectSegment(seg.id)}
                  style={{
                    padding: "0.75rem",
                    borderRadius: "8px",
                    background:
                      seg.id === activeSegmentId
                        ? "rgba(99, 102, 241, 0.2)"
                        : "rgba(15, 23, 42, 0.6)",
                    border:
                      seg.id === activeSegmentId
                        ? "1px solid var(--primary)"
                        : "1px solid var(--card-border)",
                    cursor: "pointer",
                    fontSize: "0.8rem",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontWeight: 600,
                      marginBottom: "0.35rem",
                      color: seg.score >= 0.7 ? "#fda4af" : "#fcd34d",
                    }}
                  >
                    <span>Segment Confidence</span>
                    <span>{Math.round(seg.score * 100)}%</span>
                  </div>
                  <p
                    style={{
                      color: "#cbd5e1",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    &ldquo;{seg.text}&rdquo;
                  </p>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </aside>
  );
}
