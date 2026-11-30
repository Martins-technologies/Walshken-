export const staffPresenceLabels = {
  auto: "Automatic",
  available: "Available",
  busy: "Busy",
  away: "Away",
  dnd: "Do not disturb",
} as const;

export type StaffPresenceStatus = keyof typeof staffPresenceLabels;
