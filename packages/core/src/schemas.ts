import { z } from 'zod';
import { ACTION_STATUSES } from './action-state.ts';

export const TenantIdSchema = z.string().uuid();
export const ActionStatusSchema = z.enum(ACTION_STATUSES);
export const TenantPlanSchema = z.enum(['launch', 'growth']);
export const TicketStatusSchema = z.enum([
  'open',
  'waiting_approval',
  'answered',
  'resolved',
  'handed_off',
]);
export const TicketTagSchema = z.enum(['churn_risk', 'feature_request', 'bug', 'none']);
export const MessageRoleSchema = z.enum(['customer', 'agent', 'human']);
export const ActionTypeSchema = z.enum([
  'password_reset',
  'plan_change',
  'refund',
  'cancellation',
]);

export const TenantSchema = z.object({
  id: TenantIdSchema,
  name: z.string().min(1),
  plan: TenantPlanSchema,
  status: z.string().min(1),
  stripe_customer_id: z.string().nullable(),
  created_at: z.coerce.date(),
});

export const TicketSchema = z.object({
  id: z.string().uuid(),
  tenant_id: TenantIdSchema,
  customer_ref: z.string().min(1),
  customer_email: z.string().min(1),
  subject: z.string().min(1),
  status: TicketStatusSchema,
  tag: TicketTagSchema,
  resolved_at: z.coerce.date().nullable(),
  created_at: z.coerce.date(),
});

export const MessageSchema = z.object({
  id: z.string().uuid(),
  tenant_id: TenantIdSchema,
  ticket_id: z.string().uuid(),
  role: MessageRoleSchema,
  body: z.string(),
  created_at: z.coerce.date(),
});

export const ActionSchema = z.object({
  id: z.string().uuid(),
  tenant_id: TenantIdSchema,
  ticket_id: z.string().uuid(),
  type: ActionTypeSchema,
  params: z.record(z.string(), z.unknown()),
  amount_cents: z.number().int().nonnegative().nullable(),
  reason: z.string().min(1),
  policy_line: z.string().nullable(),
  status: ActionStatusSchema,
  approver: z.string().nullable(),
  idempotency_key: z.string().min(1),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

export const ActionEventSchema = z.object({
  id: z.string().uuid(),
  tenant_id: TenantIdSchema,
  action_id: z.string().uuid(),
  from_status: ActionStatusSchema,
  to_status: ActionStatusSchema,
  actor: z.string().min(1),
  note: z.string().nullable(),
  created_at: z.coerce.date(),
});

export const AuditLogEntrySchema = z.object({
  id: z.string().uuid(),
  tenant_id: TenantIdSchema,
  ticket_id: z.string().uuid().nullable(),
  action_id: z.string().uuid().nullable(),
  actor: z.string().min(1),
  event: z.string().min(1),
  tool_calls: z.array(z.unknown()),
  policy_line: z.string().nullable(),
  reason: z.string().nullable(),
  created_at: z.coerce.date(),
});

export type Tenant = z.infer<typeof TenantSchema>;
export type Ticket = z.infer<typeof TicketSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type Action = z.infer<typeof ActionSchema>;
export type ActionEvent = z.infer<typeof ActionEventSchema>;
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;
