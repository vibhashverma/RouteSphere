import { z } from 'zod';

/** Client-side validation is a UX convenience only; the API re-validates everything. */
export const loginSchema = z.object({
  email: z.string().min(1, 'Email is required').email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

export const shipmentSchema = z.object({
  customerId: z.string().uuid('Select a customer').optional().or(z.literal('')),
  originWarehouseId: z.string().uuid('Select an origin warehouse'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  recipientName: z.string().trim().min(1, 'Recipient is required').max(120),
  deliveryAddress: z.string().trim().min(3, 'Address is required').max(300),
  deliveryLat: z.coerce.number({ error: 'Latitude must be a number' }).min(-90, 'Latitude must be between -90 and 90').max(90, 'Latitude must be between -90 and 90'),
  deliveryLng: z.coerce.number({ error: 'Longitude must be a number' }).min(-180, 'Longitude must be between -180 and 180').max(180, 'Longitude must be between -180 and 180'),
  windowStart: z.string().min(1, 'Window start is required'),
  windowEnd: z.string().min(1, 'Window end is required'),
  itemDescription: z.string().trim().min(1, 'Item description is required').max(200),
  itemQuantity: z.coerce.number().int('Whole number').min(1, 'At least 1'),
  itemWeightKg: z.coerce.number({ error: 'Weight must be a number' }).gt(0, 'Weight must be greater than 0').max(50000),
}).refine((v) => !v.windowStart || !v.windowEnd || new Date(v.windowEnd) > new Date(v.windowStart), { message: 'Window end must be after window start', path: ['windowEnd'] });

export const vehicleSchema = z.object({
  plate: z.string().trim().min(3, 'Plate must be at least 3 characters').max(20),
  type: z.enum(['van', 'truck', 'bike', 'refrigerated']),
  capacityKg: z.coerce.number({ error: 'Capacity must be a number' }).gt(0, 'Capacity must be greater than 0'),
});

export const podSchema = z.object({ recipientName: z.string().trim().min(1, 'Recipient name is required').max(120), notes: z.string().max(500).optional() });

export function fieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of err.issues) { const k = String(i.path[0] ?? '_'); out[k] ??= i.message; }
  return out;
}
