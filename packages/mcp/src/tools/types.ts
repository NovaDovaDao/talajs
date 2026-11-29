import type { MemberRole } from '@talajs/contracts'
import type { z } from 'zod'

export const READ = 'tala:read'
export const WRITE = 'tala:write'
export type Scope = typeof READ | typeof WRITE

export interface Query {
  [key: string]: string | number | boolean | undefined | null
}

/** A failed API call, with the API's error code and message (never secrets). */
export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

export interface StoreInfo {
  id: string
  name: string
  currency: string
  timezone: string
}

/**
 * What a tool may use: the Tala REST API, called as the person (their role, their stores, their
 * business), plus a little context. Tools never touch the database directly, so they can't reach
 * anything the person couldn't reach in the admin.
 */
export interface ToolContext {
  tenantId: string
  tenantName: string
  currency: string
  role: MemberRole
  scopes: readonly string[]
  /** Stores the person can work in. */
  stores: StoreInfo[]
  /** Tenant-relative API calls, e.g. `get('/items', { q: 'latte' })`. */
  get<T>(path: string, query?: Query): Promise<T>
  post<T>(path: string, body?: unknown): Promise<T>
  patch<T>(path: string, body: unknown): Promise<T>
  del<T>(path: string): Promise<T>
  /** Where the person approves a proposal in the admin. */
  proposalUrl(id: string): string
}

/**
 * A tool, independent of MCP: the admin's future chat panel can list and run the same tools.
 * `role` and `scope` are checked before `run`; the API checks again on every call it makes.
 */
export interface TalaTool<I extends z.ZodObject = z.ZodObject> {
  name: string
  title: string
  /** For the model: what it does and when to use it. */
  description: string
  scope: Scope
  role: MemberRole
  input: I
  readOnly: boolean
  /** Changes data (only `apply_proposal`); clients that honour hints ask the person first. */
  destructive?: boolean
  run(ctx: ToolContext, input: z.output<I>): Promise<unknown>
}

const RANK: Record<MemberRole, number> = { STAFF: 1, MANAGER: 2, OWNER: 3 }

/** Tools this person may use with these scopes. */
export function toolsFor(tools: readonly TalaTool[], role: MemberRole, scopes: readonly string[]) {
  const write = scopes.includes(WRITE)
  const read = write || scopes.includes(READ)
  return tools.filter((t) => RANK[role] >= RANK[t.role] && (t.scope === WRITE ? write : read))
}

export const defineTool = <I extends z.ZodObject>(tool: TalaTool<I>) => tool as unknown as TalaTool
