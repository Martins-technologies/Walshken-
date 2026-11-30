export const staffSearchCategories = [
  ["employees", "Employees", "users"],
  ["direct", "Direct messages", "message"],
  ["groups", "Group conversations", "users"],
  ["teams", "Teams", "users"],
  ["channels", "Channels", "message"],
  ["announcements", "Announcements", "bell"],
  ["projects", "Projects", "project"],
  ["tasks", "Tasks", "check"],
  ["files", "Shared files", "file"],
  ["meetings", "Meetings", "video"],
] as const;

export type StaffSearchCategory = typeof staffSearchCategories[number][0];
export type StaffSearchResult = {
  category: StaffSearchCategory;
  id: string;
  title: string;
  description: string;
  href: string;
};
