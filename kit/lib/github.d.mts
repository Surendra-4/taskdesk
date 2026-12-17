// Types for the parts of github.mjs the service imports (server/github.ts).
import type { App } from './githubapp.mjs';
export { DEFAULT_APP, appProblem, installUrl } from './githubapp.mjs';
export type { App } from './githubapp.mjs';
export type AppInUse = App & { own: boolean };
export type TokenRecord = { access_token: string; expires_at: number | null; refresh_token: string | null; refresh_expires_at: number | null; login: string | null; client_id?: string };
export const APP: Readonly<App>;
export const INSTALL_URL: string;
export const TOKEN_FILE: string;
export const APP_CONFIG: string;
export const APP_TOKEN_KEY: string;
export function appFor(file?: string): AppInUse;
export function tokenClientId(t: { client_id?: unknown } | null | undefined): string;
export function loadToken(file?: string): TokenRecord | null;
export function setApp(app: { slug?: unknown; clientId?: unknown } | null, opts?: { file?: string; cli?: { token(): string | null; accounts(): string[]; logout(user: string): void } }): { app: AppInUse; changed: boolean; signedOut: boolean };
export type GhCli = { token(): string | null; accounts(): string[]; logout(user: string): void };
export function ghCliFor(env?: Record<string, string | undefined>): GhCli;
export function guardRealGh(env?: Record<string, string | undefined>): void;
export function logout(opts?: { file?: string; cli?: GhCli }): { signedOut: boolean; login: string | null; left: string[] };
