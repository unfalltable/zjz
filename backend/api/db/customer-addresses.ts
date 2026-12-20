import { z } from "zod";
import { getD1 } from "./index";
import { shippingCountries, type ShippingCountry } from "@shared/shipping";

export const customerAddressSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  destination: z.enum(shippingCountries),
  address: z.string().trim().min(3).max(180),
  apartment: z.string().trim().max(80).default(""),
  city: z.string().trim().min(1).max(100),
  region: z.string().trim().max(100).default(""),
  postal: z.string().trim().min(3).max(20),
  phone: z.string().trim().min(7).max(30).refine((v) => v.replace(/\D/g, "").length >= 7, "Invalid phone"),
}).strict();

export type CustomerAddress = {
  firstName: string;
  lastName: string;
  destination: ShippingCountry;
  address: string;
  apartment: string;
  city: string;
  region: string;
  postal: string;
  phone: string;
  updatedAt: string;
};

export async function getCustomerAddress(ownerId: string, customerUserId: string): Promise<CustomerAddress | null> {
  if (!/^\d{1,20}$/.test(customerUserId)) return null;
  const row = await getD1().prepare(`SELECT
      first_name AS firstName, last_name AS lastName, destination, address, apartment,
      city, region, postal, phone, updated_at AS updatedAt
    FROM customer_addresses WHERE owner_id=? AND customer_user_id=? LIMIT 1`)
    .bind(ownerId, customerUserId).first<CustomerAddress>();
  return row ?? null;
}

export async function saveCustomerAddress(
  ownerId: string,
  customerUserId: string,
  input: z.infer<typeof customerAddressSchema>,
): Promise<CustomerAddress> {
  if (!/^\d{1,20}$/.test(customerUserId)) throw new Error("invalid_customer_user");
  const parsed = customerAddressSchema.parse(input);
  const now = new Date().toISOString();
  await getD1().prepare(`INSERT INTO customer_addresses
      (owner_id, customer_user_id, first_name, last_name, destination, address, apartment, city, region, postal, phone, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(owner_id, customer_user_id) DO UPDATE SET
      first_name=excluded.first_name, last_name=excluded.last_name, destination=excluded.destination,
      address=excluded.address, apartment=excluded.apartment, city=excluded.city,
      region=excluded.region, postal=excluded.postal, phone=excluded.phone, updated_at=excluded.updated_at`)
    .bind(
      ownerId, customerUserId, parsed.firstName, parsed.lastName, parsed.destination,
      parsed.address, parsed.apartment, parsed.city, parsed.region, parsed.postal, parsed.phone, now,
    ).run();
  return { ...parsed, updatedAt: now };
}
