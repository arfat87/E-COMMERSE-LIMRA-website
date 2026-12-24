/**
 * @limra/api — Shared Hono Context & Auth Types
 */

import type { CashierGuardrails } from "@limra/shared";

export interface AuthUser {
  id: string;
  email?: string | null;
  phone?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  apiTokenId?: string;
  apiTokenName?: string;
  role?: string;
  staffId?: string | null;
}

export interface AuthContext {
  user: AuthUser | null;
  staffId?: string | null;
  role: string | null;
  roleId?: string | null;
  storeId?: string | null;
  scopes?: string[];
  isApiToken?: boolean;
  posPermissions?: Record<string, unknown>;
  backofficePermissions?: Record<string, unknown>;
  roleSectionToggles?: Record<string, boolean | number>;
  sectionOverrides?: Record<string, boolean | number>;
  sectionToggles?: Record<string, boolean | number>;
  cashierGuardrails?: CashierGuardrails;
  error: string | null;
}

export type AppVariables = {
  requestId: string;
  auth?: AuthContext;
};

export type AppEnv = {
  Variables: AppVariables;
};
