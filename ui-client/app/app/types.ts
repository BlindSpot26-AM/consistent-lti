export interface LtiUser {
  name: string;
  email?: string;
  roles: string[];
  messageType?: string;
  targetStudentId?: string | null;
  targetAssignmentId?: string | null;
  context?: {
    id?: string;
    title?: string;
    label?: string;
  };
}

export interface Assignment {
  id: string;
  name: string;
}

export interface FlaggedSegment {
  id: string;
  startIndex: number;
  endIndex: number;
  text: string;
  score: number;
  reason?: string;
}

export interface DetectionResult {
  overallScore: number;
  label: "Human" | "Mixed" | "Likely AI";
  segments: FlaggedSegment[];
  scannedAt: string;
}

export interface StudentSubmission {
  studentId: string;
  studentName: string;
  submittedAt: string | null;
  text: string | null;
  detection?: DetectionResult | null;
}
