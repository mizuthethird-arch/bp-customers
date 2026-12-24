/** The files of the exports. SeaweedFS in Part 1, AWS S3 later. */
export interface ObjectStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** The file, or null when it is not there. */
  get(key: string): Promise<Uint8Array | null>;
  remove(key: string): Promise<void>;
}

export interface CustomerOrder {
  id: string;
  number: string;
  status: string;
  channel: string;
  customer_name: string | null;
  total_cents: number;
  placed_at: string;
  pickup_at: string | null;
  items: { name: string; qty: number; price_cents: number }[];
}

/** The orders of one customer account, read from ordering. */
export interface OrdersReader {
  ordersOf(userId: string): Promise<CustomerOrder[]>;
}

export interface AccountProfile {
  id: string;
  email: string;
  display_name: string;
  phone: string | null;
  locale: 'es' | 'gl';
}

/** What the other services keep about one customer account, by service. */
export type ServiceData = Record<DataService, Record<string, unknown[]>>;
export type DataService = 'payments' | 'notify' | 'growth' | 'booking' | 'channels';

export interface ServiceDataReader {
  dataOf(userId: string, orderIds: string[]): Promise<ServiceData>;
}

/** The profile of one customer account, read from identity. */
export interface ProfileReader {
  profileOf(userId: string): Promise<AccountProfile | null>;
}
