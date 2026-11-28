import type { Customer, FollowupTask, Refund, Run, Ticket, TicketStatus, Priority } from "../domain/types.js";

export interface TicketFilter {
  status?: TicketStatus;
  priority?: Priority;
}

export type TicketPatch = Partial<Pick<Ticket, "status" | "priority" | "category" | "assignee" | "tags" | "draftReply">>;

/**
 * Persistence boundary for the support desk. The JSON-file implementation is enough for a demo;
 * a Postgres implementation can be added behind the same interface without touching the agent.
 */
export interface SupportStore {
  init(): Promise<void>;
  listTickets(filter?: TicketFilter): Promise<Ticket[]>;
  getTicket(id: string): Promise<Ticket | null>;
  updateTicket(id: string, patch: TicketPatch): Promise<Ticket>;

  getCustomerByEmail(email: string): Promise<Customer | null>;
  listCustomers(): Promise<Customer[]>;

  addTask(task: FollowupTask): Promise<void>;
  listTasks(ticketId: string): Promise<FollowupTask[]>;

  addRefund(refund: Refund): Promise<void>;
  listRefunds(ticketId: string): Promise<Refund[]>;

  saveRun(run: Run): Promise<void>;
  getRun(id: string): Promise<Run | null>;
  /** Newest first. */
  listRuns(ticketId: string): Promise<Run[]>;

  /** Restore the seeded demo data and drop all runs, tasks and refunds. */
  reset(): Promise<void>;
  close(): Promise<void>;
}

export class NotFoundError extends Error {}
