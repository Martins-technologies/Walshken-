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
export type StaffSearchFilters = {
  sender?: string;
  from?: string | null;
  to?: string | null;
  attachment?: boolean;
  mentionsMe?: boolean;
};

export function hasStaffSearchMessageFilters(filters: StaffSearchFilters) {
  return Boolean(filters.sender || filters.from || filters.to || filters.attachment || filters.mentionsMe);
}

export type StaffSearchResult = {
  category: StaffSearchCategory;
  id: string;
  title: string;
  description: string;
  href: string;
};
