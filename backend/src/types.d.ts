import type { Role } from "./models.js";

export interface AuthUser {
  id: string;
  role: Role;
  collegeId?: string;
  departmentId?: string;
  sessionId?: string;
  permissions: string[];
}

declare global {
  namespace Express {
    interface Request { user?: AuthUser }
  }
}
export {};
