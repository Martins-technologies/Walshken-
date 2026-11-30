import type { Role } from "./catalog";

export const staffIdentityEnabled = () => process.env.WALSHKEN_STAFF_IDENTITY_ENABLED === "1";
export const protectedStaffRole = (role: Role) => role === "super_admin" || role === "admin";
export const loginUsernamePattern = /^[a-z0-9][a-z0-9._-]{0,59}$/;
