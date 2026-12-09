CREATE TABLE customers (
  id             CHAR(36)      NOT NULL PRIMARY KEY,
  venue_id       CHAR(36)      NOT NULL,
  user_id        CHAR(36)      NULL,
  name           VARCHAR(80)   NULL,
  phone_hash     CHAR(64)      NULL,
  phone_last3    CHAR(3)       NULL,
  email          VARCHAR(254)  NULL,
  first_order_at DATETIME(3)   NOT NULL,
  last_order_at  DATETIME(3)   NOT NULL,
  orders_count   INT UNSIGNED  NOT NULL DEFAULT 0,
  UNIQUE KEY uq_customers_user (venue_id, user_id),
  UNIQUE KEY uq_customers_phone (venue_id, phone_hash),
  UNIQUE KEY uq_customers_email (venue_id, email),
  KEY idx_customers_recent (venue_id, last_order_at, id),
  KEY idx_customers_last3 (venue_id, phone_last3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE customer_items (
  customer_id CHAR(36)      NOT NULL,
  variant_id  VARCHAR(36)   NOT NULL,
  name        VARCHAR(120)  NOT NULL,
  qty         INT UNSIGNED  NOT NULL,
  PRIMARY KEY (customer_id, variant_id),
  CONSTRAINT fk_customer_items_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
