export const caseFollowupStatuses = ["Pending", "In progress", "Waiting for applicant", "Waiting for third party", "Completed", "Cancelled"] as const;
export type CaseFollowupStatus = (typeof caseFollowupStatuses)[number];
export const caseFollowupBuckets = ["all", "open", "upcoming", "overdue", "completed", "cancelled"] as const;
export type CaseFollowupBucket = (typeof caseFollowupBuckets)[number];

export type CaseFollowup = {
  id: string;
  caseId: string;
  caseReference: string;
  title: string;
  kind: string;
  description: string;
  instructions: string;
  employeeId: string;
  staffName: string;
  priority: string;
  status: CaseFollowupStatus;
  dueAt: string;
  reminderAt: string | null;
  timeZone: string;
  completedAt: string | null;
  revision: number;
  overdue: boolean;
};

export type CaseFollowupHistory = {
  id: string;
  followupId: string;
  action: string;
  actorName: string;
  staffName: string;
  status: CaseFollowupStatus;
  details: string;
  dueAt: string;
  createdAt: string;
};

export type CaseFollowupData = {
  rows: CaseFollowup[];
  staff: {id: string; name: string; employee_no: string}[];
  taskTypes: string[];
  priorities: string[];
  events: CaseFollowupHistory[];
  viewerId: string;
  timeZone: string;
  canManage: boolean;
  closed: boolean;
  page: number;
  hasNext: boolean;
};

export type CaseFollowupOptions = { taskTypes: string[]; priorities: string[]; revision: number; updatedAt: string | null };
